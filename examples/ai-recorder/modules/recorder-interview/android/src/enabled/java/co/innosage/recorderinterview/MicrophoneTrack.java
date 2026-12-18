package co.innosage.recorderinterview;

import android.annotation.SuppressLint;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecordingConfiguration;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.SystemClock;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.Arrays;
import java.util.List;

/** A bounded mono WAV, with silence (not microphone input) when disabled. */
final class MicrophoneTrack {
    interface Listener {
        void micState(String state);
        void finished(File wave, String error, boolean hasMicInput);
    }

    private static final int RATE = SessionTimeline.AUDIO_RATE;
    private static final long MAX_SAMPLES = SessionTimeline.captureSamples(SessionTimeline.CAPTURE_LIMIT_MS);
    private static final int CHUNK = RATE / 50;
    private final long startMs;
    private final File file;
    private final Handler main;
    private final Listener listener;
    private volatile long finishMs = Long.MAX_VALUE;
    private static final class Request {
        final boolean enabled;
        volatile boolean systemSilenced;
        Request(boolean enabled) { this.enabled = enabled; }
    }
    private volatile Request request;

    MicrophoneTrack(long startMs, File file, boolean enabled, Handler main, Listener listener) {
        this.startMs = startMs;
        this.file = file;
        this.request = new Request(enabled);
        this.main = main;
        this.listener = listener;
        new Thread(this::write, "demo-microphone").start();
    }

    boolean wanted() { return request.enabled; }

    void set(boolean on) {
        if (request.enabled != on) request = new Request(on);
    }

    void finish(long durationMs) {
        set(false);
        finishMs = Math.max(1, SessionTimeline.captureMillis(durationMs));
    }

    private long elapsed() {
        return SessionTimeline.captureMillis(SystemClock.elapsedRealtime() - startMs);
    }

    private boolean beforeDeadline() {
        return finishMs == Long.MAX_VALUE && elapsed() < SessionTimeline.CAPTURE_LIMIT_MS;
    }

    private void state(Request associated, String value) {
        main.post(() -> { if (associated == request) listener.micState(value); });
    }

    @SuppressLint("MissingPermission") // The activity only requests the microphone via a user action.
    private void write() {
        AudioRecord recorder = null;
        AudioManager.AudioRecordingCallback silencing = null;
        Request active = null, denied = null, previous = null;
        String terminalError = null;
        var pcm = new short[CHUNK];
        var bytes = new byte[CHUNK * 2];
        long samples = 0L;
        var input = new SessionTimeline.MicEvidence();
        try (RandomAccessFile wave = new RandomAccessFile(file, "rw")) {
            wave.setLength(0);
            wave.write(new byte[44]);
            while (true) {
                long end = finishMs;
                if (end != Long.MAX_VALUE && samples >= end * RATE / 1000) break;
                Request snapshot = request;
                // Drop a late read and release the mic even before the main thread wakes.
                boolean live = snapshot.enabled && samples < MAX_SAMPLES && beforeDeadline();
                if (recorder != null && (!live || snapshot != active)) {
                    close(recorder, silencing); silencing = null;
                    recorder = null;
                }
                if (live && snapshot.systemSilenced && denied != snapshot) {
                    if (recorder != null) close(recorder, silencing);
                    silencing = null;
                    recorder = null;
                    denied = snapshot;
                    state(snapshot, "Unavailable");
                }
                if (snapshot != previous && !live) state(snapshot, "Off");
                previous = snapshot;
                if (recorder == null && live && snapshot != denied) {
                    state(snapshot, "Starting");
                    try {
                        int min = AudioRecord.getMinBufferSize(RATE,
                                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                        if (min < 0) throw new IllegalStateException("Audio configuration unavailable");
                        recorder = new AudioRecord(MediaRecorder.AudioSource.MIC, RATE,
                                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                                Math.max(min * 2, SessionTimeline.LIVE_BUFFER_FRAMES * 2));
                        if (recorder.getState() != AudioRecord.STATE_INITIALIZED) {
                            throw new IllegalStateException("Microphone unavailable");
                        }
                        if (snapshot != request || !beforeDeadline()) {
                            close(recorder, silencing); silencing = null;
                            recorder = null;
                            continue;
                        }
                        // Android can report a silenced AudioRecord while read() still
                        // successfully returns zeros (sensor privacy or competing input). Latch
                        // this per request, not per timeline; Android lifting the silence must
                        // not reactivate us without an explicit user action.
                        if (Build.VERSION.SDK_INT >= 29) {
                            silencing = systemSilenceCallback(recorder.getAudioSessionId(), snapshot);
                            recorder.registerAudioRecordingCallback(main::post, silencing);
                        }
                        recorder.startRecording();
                        if (Build.VERSION.SDK_INT >= 29) {
                            var config = recorder.getActiveRecordingConfiguration();
                            if (config != null && config.isClientSilenced()) snapshot.systemSilenced = true;
                        }
                        if (snapshot.systemSilenced) throw new IllegalStateException("System silenced the microphone");
                        if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                            throw new IllegalStateException("Microphone did not start");
                        }
                        if (snapshot != request || !beforeDeadline()) {
                            close(recorder, silencing); silencing = null;
                            recorder = null;
                            continue;
                        }
                        active = snapshot;
                        // Time spent arming the device is silence, not shifted speech.
                        long startedSamples = Math.max(samples, SessionTimeline.captureSamples(elapsed()));
                        if (startedSamples > samples) {
                            wave.setLength(44 + startedSamples * 2);
                            wave.seek(44 + startedSamples * 2);
                            samples = startedSamples;
                        }
                        state(snapshot, "On");
                    } catch (RuntimeException failure) {
                        if (recorder != null) close(recorder, silencing);
                        silencing = null;
                        recorder = null;
                        denied = snapshot;
                        state(snapshot, "Unavailable");
                    }
                }

                int count;
                if (recorder != null) {
                    count = recorder.read(pcm, 0, CHUNK, AudioRecord.READ_BLOCKING);
                    if (snapshot.systemSilenced) {
                        Arrays.fill(pcm, (short) 0);
                        close(recorder, silencing); silencing = null;
                        recorder = null;
                        denied = snapshot;
                        state(snapshot, "Unavailable");
                        continue;
                    }
                    long now = elapsed();
                    if (SessionTimeline.failedLiveRead(count, samples, now, request == active, finishMs != Long.MAX_VALUE)) {
                        // Leave the incomplete source private. Do not pad an
                        // untrusted timeline into a seemingly valid WAV.
                        throw new IOException("Live microphone continuity lost");
                    }
                    if (count <= 0) {
                        close(recorder, silencing); silencing = null; // superseded by mute, Stop or the deadline
                        recorder = null;
                        continue;
                    }
                    count = (int) Math.min(count, MAX_SAMPLES - samples);
                    if (request == active && snapshot.enabled && beforeDeadline()) {
                        // Digital silence is valid input. Never count synthetic zero fill.
                        input.accept(samples, count);
                        for (int i = 0; i < count; ++i) {
                            bytes[2 * i] = (byte) pcm[i];
                            bytes[2 * i + 1] = (byte) (pcm[i] >>> 8);
                        }
                    } else {
                        Arrays.fill(bytes, 0, count * 2, (byte) 0);
                    }
                    Arrays.fill(pcm, 0, count, (short) 0);
                } else {
                    long target = SessionTimeline.captureSamples(end == Long.MAX_VALUE ? elapsed() : end);
                    count = (int) Math.max(0, Math.min(CHUNK, target - samples));
                    if (count == 0) { SystemClock.sleep(8); continue; }
                    Arrays.fill(bytes, 0, count * 2, (byte) 0);
                }
                wave.write(bytes, 0, count * 2);
                Arrays.fill(bytes, 0, count * 2, (byte) 0);
                samples += count;
            }
            long byteCount = finishMs * RATE / 1000 * 2;
            wave.setLength(44 + byteCount);
            wave.seek(0);
            writeHeader(wave, (int) byteCount);
        } catch (RuntimeException | IOException failure) {
            terminalError = "Could not finish the local audio timeline.";
        } finally {
            if (recorder != null) close(recorder, silencing);
            Arrays.fill(pcm, (short) 0);
            Arrays.fill(bytes, (byte) 0);
            state(request, "Off");
            String error = terminalError;
            boolean hasMicInput = error == null && input.included(finishMs);
            main.post(() -> listener.finished(file, error, hasMicInput));
        }
    }

    @androidx.annotation.RequiresApi(29)
    private AudioManager.AudioRecordingCallback systemSilenceCallback(int id, Request owner) {
        return new AudioManager.AudioRecordingCallback() {
            @Override public void onRecordingConfigChanged(List<AudioRecordingConfiguration> configs) {
                for (var info : configs) {
                    if (info.getClientAudioSessionId() == id && info.isClientSilenced()) {
                        owner.systemSilenced = true;
                    }
                }
            }
        };
    }

    private static void close(AudioRecord recorder, AudioManager.AudioRecordingCallback silencing) {
        // release() alone does not shut down the Java recording monitor or its thread.
        if (Build.VERSION.SDK_INT >= 29 && silencing != null) {
            try { recorder.unregisterAudioRecordingCallback(silencing); } catch (RuntimeException ignored) { }
        }
        try {
            if (recorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) recorder.stop();
        } catch (RuntimeException ignored) {
            // Still force release.
        } finally {
            recorder.release();
        }
    }

    private static void writeHeader(RandomAccessFile output, int byteCount) throws IOException {
        output.writeBytes("RIFF"); le32(output, byteCount + 36);
        output.writeBytes("WAVEfmt "); le32(output, 16);
        le16(output, 1); le16(output, 1);
        le32(output, RATE); le32(output, RATE * 2);
        le16(output, 2); le16(output, 16);
        output.writeBytes("data"); le32(output, byteCount);
    }

    private static void le16(RandomAccessFile file, int n) throws IOException {
        file.writeByte(n); file.writeByte(n >>> 8);
    }
    private static void le32(RandomAccessFile file, int n) throws IOException {
        le16(file, n); le16(file, n >>> 16);
    }
}
