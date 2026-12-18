package co.innosage.recorderinterview;

import android.Manifest;
import android.content.pm.PackageManager;
import android.hardware.display.DisplayManager;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.os.SystemClock;
import android.util.Log;
import android.util.Rational;
import android.view.Surface;
import android.view.WindowManager;
import android.widget.FrameLayout;
import androidx.activity.ComponentActivity;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.CameraState;
import androidx.camera.core.Preview;
import androidx.camera.core.UseCaseGroup;
import androidx.camera.core.ViewPort;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.video.FallbackStrategy;
import androidx.camera.video.FileOutputOptions;
import androidx.camera.video.Quality;
import androidx.camera.video.QualitySelector;
import androidx.camera.video.Recorder;
import androidx.camera.video.VideoCapture;
import androidx.camera.video.VideoRecordEvent;
import androidx.camera.view.PreviewView;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.Observer;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.transformer.Transformer;
import co.innosage.recorderinterview.SessionTimeline.MissingCause;
import java.io.File;
import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/** Main-thread controller. The Android lifecycle, not the JS wall clock, owns sensor closure. */
@UnstableApi
final class InterviewCaptureController implements StopHandoff.Receiver {
    private static final String TAG = "RecorderInterview";
    private enum Phase { READY, CAPTURING, SAVING }
    // Only touched by the main-thread controller. An Activity replacement cannot
    // race the verify/remux worker for the same durable draft.
    private static final HashSet<String> exportsInFlight = new HashSet<>();
    // Only one controller captures. A replacement waits for a stopped take,
    // never alongside it. This slot contains no strong Activity reference.
    private static StopHandoff pendingStop;
    private StopHandoff detachedStop;

    private final ComponentActivity host;
    private final Consumer<Map<String, Object>> onChange;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final CameraGate gate = new CameraGate();
    private final ArrayList<SessionTimeline.Segment> clips = new ArrayList<>();
    private final InterviewStore store;
    private final DisplayManager displays;
    private Phase phase = Phase.READY;
    private boolean foreground, destroyed, previewPlaying, micArmed, canRetry;
    private long startMs, stoppedMs, nextSpaceCheck;
    private String stopReason = "";
    private File sessionDir, audioFile;
    private String outputId;
    private boolean journaled, portrait;
    private String videoFailure;
    private int takeRotation = -1;
    private String cameraText = "Off", micText = "Off", note = "";
    private String missingSource = "", cameraWarning = "";
    private MicrophoneTrack microphone;
    private LockedMicService.Lease lockMic;
    private boolean lockedRecording;

    private boolean screenLocked() {
        var power = host.getSystemService(android.os.PowerManager.class);
        var keyguard = host.getSystemService(android.app.KeyguardManager.class);
        return (power != null && !power.isInteractive()) || (keyguard != null && keyguard.isKeyguardLocked());
    }

    private void armLockMic() {
        if (!foreground || lockMic != null ||
                !host.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) return;
        lockMic = LockedMicService.request(host, this::finishRecording, this::lostLockMic, () -> {
            // Unlock can return to another activity. A resumed Recorder can keep an
            // already-live mic. A background app never reacquires or retains it on unlock.
            if (lockedRecording && !host.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED) && !screenLocked()) {
                micOff(); note = "Microphone paused outside Recorder."; redraw();
            }
        }, () -> {
            if (phase == Phase.CAPTURING && micArmed) {
                micOff(); note = "Microphone paused when the recording notification was dismissed."; redraw();
            }
        });
        if (lockMic == null) missingSource = "Lock-screen audio is unavailable. Keep Recorder open, or enable its notifications.";
    }
    private void lostLockMic() {
        lockMic = null;
        if (phase != Phase.CAPTURING || destroyed) return;
        if (!foreground) micOff();
        missingSource = "Lock-screen audio is unavailable. Keep Recorder open, or enable its notifications.";
        redraw();
    }
    private void releaseLockMic() {
        lockedRecording = false;
        LockedMicService.release(lockMic); lockMic = null;
    }

    private Transformer exporter;
    private ProcessCameraProvider provider;
    private Camera bound;
    private Preview preview;
    private PreviewView previewSurface;
    private VideoCapture<Recorder> capture;
    private CameraDeadline.WriterTasks writerTasks;
    private Observer<CameraState> hardwareObserver;
    private FrameLayout viewport;

    private final DisplayManager.DisplayListener displayChanges = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) { }
        @Override public void onDisplayRemoved(int id) { }
        @Override public void onDisplayChanged(int id) {
            if (viewport == null || viewport.getDisplay() == null || viewport.getDisplay().getDisplayId() != id) return;
            final int rotation = currentRotation();
            if (preview != null) preview.setTargetRotation(rotation);
            if (phase == Phase.READY && capture != null && !canRetry) capture.setTargetRotation(rotation);
        }
    };
    private int currentRotation() {
        var display = (viewport != null ? viewport : host.getWindow().getDecorView()).getDisplay();
        return display != null ? display.getRotation() : Surface.ROTATION_0;
    }
    private static boolean portraitRotation(int rotation) {
        // CameraX's supported phones use portrait as the natural Android orientation.
        return rotation == Surface.ROTATION_0 || rotation == Surface.ROTATION_180;
    }
    private boolean isPortrait(int rotation) {
        // Also support naturally landscape devices: configuration is already updated for display changes.
        return host.getResources().getConfiguration().orientation == android.content.res.Configuration.ORIENTATION_PORTRAIT
                || (host.getResources().getConfiguration().orientation == android.content.res.Configuration.ORIENTATION_UNDEFINED
                    && portraitRotation(rotation));
    }

    private int attempts;
    private boolean startedBlack, blackOnlyAllowed;
    private static final class Take {
        final File file;
        final CameraDeadline deadline;
        boolean cameraFault;
        long start = -1;
        // Main writes once. The CameraX callback must observe the cut at
        // dispatch, not from a handler which can run after a later Pause.
        volatile long cut = Long.MAX_VALUE;
        Take(File file, long elapsedMs) {
            this.file = file;
            deadline = new CameraDeadline(elapsedMs);
        }
    }
    private Take take;

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (destroyed || phase != Phase.CAPTURING) return;
            if (finishIfExpired()) return;
            long now = SystemClock.elapsedRealtime();
            if (now >= nextSpaceCheck) {
                nextSpaceCheck = now + 2_000;
                if (lockedRecording && (!LockedMicService.active(lockMic, host) || !screenLocked())) {
                    micOff(); note = "Microphone paused outside Recorder.";
                }
                if (!hasExportHeadroom(elapsed(), !clips.isEmpty() || take != null || gate.wanted())) {
                    stopReason = "Low storage. Recording stopped to leave room to save.";
                    finishRecording(); return;
                }
            }
            redraw();
            if (phase == Phase.CAPTURING) handler.postDelayed(this, 250);
        }
    };

    InterviewCaptureController(ComponentActivity host, Consumer<Map<String, Object>> onChange) {
        this.host = host;
        this.onChange = onChange;
        foreground = host.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED);
        store = new InterviewStore(host.getFilesDir());
        displays = host.getSystemService(DisplayManager.class);
        if (displays != null) displays.registerDisplayListener(displayChanges, handler);
        if (pendingStop != null) {
            phase = Phase.SAVING;
            stoppedMs = pendingStop.durationMs;
            note = "Finishing the stopped recording…";
            pendingStop.attach(this);
            return;
        }
        var retained = store.recover();
        if (retained != null) {
            if (store.findSaved(retained.id) != null) {
                // The app stopped after the atomic commit but before scratch cleanup. The Library
                // already sees the file; a second commit or duplicate row would be wrong.
                store.clearCommittedDraft(retained.directory, retained.id);
            } else {
                restoreDraft(retained, true);
                note = "This take is still on this device and has not been added to Library.";
            }
        }
    }

    private void restoreDraft(InterviewStore.Draft retained, boolean durable) {
        sessionDir = retained.directory;
        audioFile = retained.audio;
        clips.clear();
        clips.addAll(retained.clips);
        startedBlack = blackOnlyAllowed = retained.clips.isEmpty(); // Validated journal or stopped handoff.
        stoppedMs = retained.durationMillis;
        outputId = retained.id;
        portrait = retained.portrait;
        journaled = durable;
        canRetry = true;
    }

    @Override public void acceptStop(StopHandoff take) {
        if (destroyed || pendingStop != take) return;
        pendingStop = null;
        if (take.draft != null) restoreDraft(take.draft, take.journaled);
        if (take.published) StopHandoff.publish(take.id, take.durationMs);
        phase = Phase.READY;
        note = take.note;
        redraw();
    }

    private boolean retryable() {
        return videoFailure == null && store.canRetry(sessionDir, audioFile, stoppedMs, clips, outputId, blackOnlyAllowed);
    }

    private void transferStop(boolean saved, String message) {
        var source = !saved && retryable()
                ? new InterviewStore.Draft(sessionDir, audioFile, stoppedMs, clips, outputId, portrait) : null;
        detachedStop.complete(source, journaled, saved, message);
    }

    ComponentActivity activity() { return host; }
    void onForeground() {
        foreground = true;
        lockedRecording = false;
        if (finishIfExpired()) return;
        redraw(); // Resuming the host never implies resuming either input.
    }
    boolean canKeepMicForCameraPermission() {
        return foreground && phase == Phase.CAPTURING && micArmed && !gate.wanted() && !gate.closing();
    }
    void onBackground() {
        foreground = false;
        if (finishIfExpired()) return;
        boolean wasTaking = phase == Phase.CAPTURING;
        if (gate.wanted() || gate.closing()) disableCamera();
        lockedRecording = SessionTimeline.keepLiveMicOnLock(wasTaking, micArmed, "On".equals(micText),
                screenLocked(), LockedMicService.active(lockMic, host));
        if (!lockedRecording && (micArmed || (microphone != null && microphone.wanted()))) micOff();
        if (wasTaking) note = lockedRecording ? "Screen locked. Microphone continues; camera is off."
                : "Microphone paused outside Recorder. Turn inputs back on when ready.";
        redraw();
    }
    void dispose() {
        if (destroyed) return;
        destroyed = true;
        foreground = false;
        if (pendingStop != null) pendingStop.detach(this);
        // Teardown during capture also closes both inputs into a private retry
        // draft. It never starts an export on behalf of an absent Activity.
        if (phase == Phase.CAPTURING) finishRecording();
        if (sessionDir != null && (phase == Phase.SAVING || (canRetry && !journaled))) {
            detachedStop = pendingStop = new StopHandoff(outputId, stoppedMs);
            if (canRetry) transferStop(false, note);
        }
        handler.removeCallbacks(tick);
        if (displays != null) displays.unregisterDisplayListener(displayChanges);
        if (gate.wanted() || gate.closing()) disableCamera();
        detachHardwareObserver();
        if (detachedStop != null && phase == Phase.SAVING) maybeExport();
        viewport = null;
        host.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    Map<String, Object> snapshot() {
        Map<String, Object> result = new HashMap<>();
        result.put("phase", phase == Phase.READY ? "idle" : phase == Phase.CAPTURING ? "recording" : "saving");
        result.put("elapsedMs", phase == Phase.CAPTURING ? elapsed() : phase == Phase.SAVING ? stoppedMs : 0L);
        result.put("camera", cameraText);
        result.put("mic", micText);
        result.put("preview", previewPlaying);
        result.put("cameraBusy", gate.closing() || (take != null && !gate.wanted()) ||
                ("Opening".equals(cameraText) && !previewPlaying));
        result.put("note", note);
        result.put("stopReason", stopReason);
        result.put("warning", !missingSource.isEmpty() && (!micArmed || lockMic == null) ? missingSource : cameraWarning);
        result.put("canRetry", canRetry);
        var pending = StopHandoff.unclaimed();
        result.put("committedId", pending == null ? null : pending.id);
        result.put("committedDurationMs", pending == null ? 0L : pending.durationMs);
        var failure = StopHandoff.unclaimedFailure();
        result.put("failureId", failure == null ? null : failure.id);
        result.put("failureMessage", failure == null ? null : failure.message);
        return result;
    }

    private void redraw() { if (!destroyed) onChange.accept(snapshot()); }
    private boolean hasExportHeadroom(long elapsed, boolean mixed) {
        return host.getFilesDir().getUsableSpace() >= SessionTimeline.exportReserve(elapsed, mixed);
    }
    private boolean has(String permission) { return host.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED; }

    void setMicrophone(boolean enabled) {
        if (finishIfExpired() || !foreground || phase != Phase.CAPTURING || "Closing".equals(micText)) return;
        if (!enabled) micOff();
        else if (!micArmed && has(Manifest.permission.RECORD_AUDIO)) {
            armLockMic();
            micArmed = true;
            micText = "Starting";
            microphone.set(true);
        } else if (!has(Manifest.permission.RECORD_AUDIO)) note = "Microphone permission was not granted.";
        redraw();
    }

    private void micOff() {
        releaseLockMic();
        micArmed = false;
        if (microphone != null) {
            microphone.set(false);
            if (!micText.equals("Off")) micText = "Closing";
        } else { micText = "Off"; }
    }

    void openCamera(FrameLayout target) {
        if (finishIfExpired() || target == null || !target.isAttachedToWindow()) return;
        if (viewport != null && viewport != target && gate.wanted()) disableCamera();
        viewport = target;
        if (!foreground || phase == Phase.SAVING || canRetry) return;
        if (gate.wanted()) return;
        if (take != null) return; // Never start a new preview while its predecessor is finalizing.
        if (!has(Manifest.permission.CAMERA)) {
            note = "Camera permission was not granted.";
            redraw();
            return;
        }
        if (phase == Phase.CAPTURING && !hasExportHeadroom(elapsed(), true)) {
            cameraWarning = "Not enough free space to add camera. Audio recording continues.";
            redraw(); return;
        }
        int revision = gate.open(foreground);
        cameraWarning = "";
        if (revision < 0) return;
        if (phase == Phase.CAPTURING) host.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        cameraText = "Opening";
        note = "Frame only what participants have agreed to record.";
        redraw();
        var future = ProcessCameraProvider.getInstance(host);
        future.addListener(() -> {
            if (!gate.accepts(revision) || !foreground || destroyed || finishIfExpired()) return;
            try {
                provider = future.get();
                var view = new PreviewView(host);
                previewSurface = view;
                view.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
                view.setScaleType(PreviewView.ScaleType.FIT_CENTER);
                viewport.addView(view, 0, new FrameLayout.LayoutParams(-1, -1));
                preview = new Preview.Builder().build();
                preview.setSurfaceProvider(view.getSurfaceProvider());
                writerTasks = new CameraDeadline.WriterTasks();
                capture = VideoCapture.withOutput(new Recorder.Builder().setExecutor(writerTasks).setQualitySelector(
                        QualitySelector.from(Quality.HD, FallbackStrategy.lowerQualityOrHigherThan(Quality.HD))).build());
                int rotation = currentRotation();
                int outputRotation = phase == Phase.CAPTURING && takeRotation >= 0 ? takeRotation : rotation;
                boolean outputPortrait = phase == Phase.CAPTURING ? portrait : isPortrait(rotation);
                preview.setTargetRotation(rotation);
                capture.setTargetRotation(outputRotation);
                // Preview and video use the same sensor crop. The surface fits that whole
                // frame (letterboxes if needed), rather than hiding edges behind the preview.
                ViewPort crop = new ViewPort.Builder(outputPortrait ? new Rational(9, 16) : new Rational(16, 9),
                        outputRotation).setScaleType(ViewPort.FILL_CENTER).build();
                UseCaseGroup group = new UseCaseGroup.Builder().setViewPort(crop)
                        .addUseCase(preview).addUseCase(capture).build();
                bound = provider.bindToLifecycle(host, CameraSelector.DEFAULT_BACK_CAMERA, group);
                hardwareObserver = cameraState -> hardwareChanged(cameraState);
                bound.getCameraInfo().getCameraState().observeForever(hardwareObserver);
                if (!gate.accepts(revision)) return; // Observer can synchronously report a fault.
                view.getPreviewStreamState().observe(host, stream -> {
                    if (!foreground || !gate.accepts(revision)) return;
                    previewPlaying = stream == PreviewView.StreamState.STREAMING;
                    if (previewPlaying && take == null) {
                        cameraText = "Preview";
                        if (phase == Phase.CAPTURING) startSegment();
                    }
                    redraw();
                });
            } catch (Exception failure) {
                Log.w(TAG, "Could not open a new camera session", failure);
                cameraFailed("Camera did not open. You can record without it.");
            }
        }, host.getMainExecutor());
    }

    private void hardwareChanged(CameraState state) {
        if (state == null) return;
        if (gate.closing() && state.getType() == CameraState.Type.CLOSED) {
            confirmCameraOff();
        } else if (gate.wanted() && state.getError() != null) {
            cameraFailed("Camera interrupted. Resume only after checking the scene.");
        }
    }

    private void cameraFailed(String previewMessage) {
        if (phase == Phase.CAPTURING && take != null) {
            // Latch the fault before closing the deadline. A worker which
            // never got to start() must not report a deliberate camera pause.
            take.cameraFault = true;
            videoFailure = "The camera was interrupted during capture.";
            finishRecording();
        } else {
            // No writer started: this is still a valid camera-off interval.
            // Keep the running audio/timeline and let the user retry opening.
            cameraWarning = previewMessage;
            disableCamera();
            note = previewMessage;
            redraw();
        }
    }

    void detachViewport(FrameLayout target) {
        if (viewport != target) return;
        disableCamera();
        viewport = null;
        if (phase == Phase.CAPTURING) {
            micOff();
            note = "Capture view changed. Turn each input on only when ready.";
            redraw();
        }
    }

    void leaveVideoMode() {
        if (phase != Phase.READY || canRetry) return;
        disableCamera();
        sessionDir = null; // Dropping UI ownership never discards an incomplete take.
        note = "";
        redraw();
    }

    void disableCamera() {
        if (!gate.wanted() && !gate.closing()) return;
        if (gate.closing()) return;
        gate.stop(); // reject pending preview/open/start callbacks before any UI or driver shutdown.
        cutSegment();
        previewPlaying = false;
        cameraText = "Closing…";
        if (phase == Phase.CAPTURING) note = "Wait for Camera: Off before showing sensitive material.";
        if (previewSurface != null) {
            PreviewView removed = previewSurface;
            removed.getPreviewStreamState().removeObservers(host);
            if (removed.getParent() instanceof FrameLayout parent) parent.removeView(removed);
            previewSurface = null;
        }
        if (preview != null) preview.setSurfaceProvider(null);
        if (provider != null && preview != null && capture != null) provider.unbind(preview, capture);
        preview = null;
        capture = null;
        if (bound == null) {
            confirmCameraOff();
        } else {
            // If unbind happened before the camera ever opened, CameraX may already be CLOSED
            // and emit no new value. Read the state after a turn of its lifecycle executor.
            Camera previous = bound;
            handler.postDelayed(() -> {
                if (destroyed || !gate.closing() || bound != previous) return;
                CameraState snapshot = previous.getCameraInfo().getCameraState().getValue();
                if (snapshot != null && snapshot.getType() == CameraState.Type.CLOSED) confirmCameraOff();
            }, 160);
        }
        redraw();
    }

    private void confirmCameraOff() {
        if (!gate.closing()) return;
        detachHardwareObserver();
        gate.closed();
        cameraText = "Off";
        host.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (phase == Phase.CAPTURING) {
            note = micArmed ? "Camera stopped. The microphone can still hear you."
                            : "Camera stopped. Resume only when the scene is safe.";
        }
        if (phase == Phase.READY) note = "";
        Log.i(TAG, "camera_closed elapsed_ms=" + elapsed());
        redraw();
        maybeExport();
    }

    private void detachHardwareObserver() {
        if (bound != null && hardwareObserver != null) {
            bound.getCameraInfo().getCameraState().removeObserver(hardwareObserver);
        }
        hardwareObserver = null;
        bound = null;
    }

    private long elapsed() {
        return startMs == 0 ? 0 : SessionTimeline.captureMillis(SystemClock.elapsedRealtime() - startMs);
    }

    // A lifecycle, permission or camera callback can beat the delayed UI tick after sleep.
    private boolean finishIfExpired() {
        if (phase != Phase.CAPTURING || elapsed() < SessionTimeline.CAPTURE_LIMIT_MS) return false;
        finishRecording();
        return true;
    }

    void begin(boolean enableMic) {
        if (!foreground || phase != Phase.READY || canRetry || !gate.canBegin(previewPlaying, enableMic)) return;
        if (enableMic && !has(Manifest.permission.RECORD_AUDIO)) {
            note = "Microphone permission was not granted. Mute it to start a video without audio.";
            redraw();
            return;
        }
        if (new StatFs(host.getFilesDir().getAbsolutePath()).getAvailableBytes() < 512L * 1024 * 1024) {
            note = "Need 512 MB of free storage for an interview video.";
            redraw(); return;
        }
        File nextDir;
        try {
            store.prepare();
            nextDir = store.newDraftDirectory();
        } catch (IOException failure) {
            note = "Could not start a private local session."; redraw(); return;
        }
        sessionDir = nextDir;
        outputId = "interview-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date())
                + "-" + UUID.randomUUID().toString().substring(0, 8) + ".mp4";
        journaled = false;
        canRetry = false;
        takeRotation = currentRotation();
        portrait = isPortrait(takeRotation);
        if (capture != null) capture.setTargetRotation(takeRotation);
        micArmed = enableMic;
        micText = micArmed ? "Starting" : "Off";
        clips.clear();
        attempts = 0;
        startedBlack = !gate.wanted();
        blackOnlyAllowed = false;
        cameraWarning = "";
        missingSource = "";
        videoFailure = null;
        phase = Phase.CAPTURING;
        if (enableMic) armLockMic();
        startMs = SystemClock.elapsedRealtime();
        nextSpaceCheck = startMs; stopReason = "";
        audioFile = null;
        if (gate.wanted()) host.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        final File run = sessionDir;
        microphone = new MicrophoneTrack(startMs, new File(run, "speech.wav"),
                micArmed && has(Manifest.permission.RECORD_AUDIO), handler, new MicrophoneTrack.Listener() {
            @Override public void micState(String now) {
                if (sessionDir != run || destroyed) return;
                if ((now.equals("On") || now.equals("Starting")) && !micArmed) return;
                if (now.equals("Unavailable")) {
                    releaseLockMic();
                    micArmed = false;
                    microphone.set(false);
                    missingSource = "Mic unavailable for part of this take.";
                    note = missingSource;
                }
                micText = now;
                Log.i(TAG, "mic_state=" + now + " elapsed_ms=" + elapsed());
                redraw();
            }
            @Override public void finished(File file, String error, boolean hasMicInput) {
                if (sessionDir != run || (destroyed && detachedStop == null)) return;
                if (error != null) {
                    if (phase == Phase.CAPTURING) {
                        phase = Phase.SAVING;
                        stoppedMs = Math.max(1, elapsed());
                        disableCamera();
                        cutSegment();
                    }
                    fail(error);
                    return;
                }
                blackOnlyAllowed = startedBlack && hasMicInput;
                audioFile = file;
                maybeExport();
            }
        });
        if (previewPlaying && gate.wanted()) startSegment();
        note = "";
        handler.removeCallbacks(tick);
        handler.postDelayed(tick, 250);
        redraw();
    }

    private void startSegment() {
        if (finishIfExpired() || phase != Phase.CAPTURING || !gate.wanted() || !foreground ||
                !previewPlaying || take != null || capture == null) return;
        final Take next = new Take(new File(sessionDir,
                String.format(Locale.ROOT, "part-%03d.mp4", ++attempts)), elapsed());
        take = next;
        cameraText = "Starting";
        final long origin = startMs;
        final var recorder = capture.getOutput();
        final var tasks = writerTasks;
        final var context = host.getApplicationContext();
        // Neither starting the writer nor attaching its pre-armed deadline may
        // wait for the UI thread. Only the controller thread can change state.
        new Thread(() -> {
            try {
                boolean submitted = tasks.start(next.deadline, () -> SystemClock.elapsedRealtime() - origin, budget -> {
                    var options = new FileOutputOptions.Builder(next.file).setDurationLimitMillis(budget).build();
                    var pending = recorder.prepareRecording(context, options);
                    return () -> {
                        var recording = pending.start(Runnable::run, event -> {
                            // Stamp at CameraX dispatch, not UI delivery.
                            if (event instanceof VideoRecordEvent.Start || event instanceof VideoRecordEvent.Finalize) {
                                long cutAtDispatch = next.cut;
                                long at = SystemClock.elapsedRealtime() - origin;
                                handler.post(() -> cameraEvent(next, event, at, cutAtDispatch));
                            }
                        });
                        return recording::stop;
                    };
                });
                if (!submitted) handler.post(() -> segmentNotStarted(next, MissingCause.SKIPPED_BEFORE_START));
            } catch (RuntimeException broken) {
                Log.w(TAG, "Could not start local segment", broken);
                handler.post(() -> segmentNotStarted(next, MissingCause.START_FAILED));
            }
        }, "recorder-camera-start").start();
        redraw();
    }

    private void segmentNotStarted(Take candidate, MissingCause cause) {
        if (take != candidate) return;
        candidate.deadline.stop();
        segmentMissing(candidate, candidate.cameraFault ? MissingCause.HARDWARE_FAILED : cause,
                0, "The camera could not start a video segment.");
        take = null;
        redraw();
        maybeExport();
    }

    private void segmentMissing(Take candidate, MissingCause cause, long millis, String reason) {
        // Keep take attached until the stop path has finished changing state.
        // If Stop already ran, maybeExport resumes below after take is cleared.
        switch (SessionTimeline.missingSegment(clips, cause, candidate.file.length(), millis, elapsed(), candidate.cut, startedBlack)) {
            case KEEP_PRIVATE:
                videoFailure = reason;
                finishRecording();
                return;
            case FINISH:
                finishRecording();
                return;
            case PAUSED:
                return; // already stopped or explicitly paused before any writer output
        }
    }

    private void cameraEvent(Take candidate, VideoRecordEvent event, long at, long cutAtDispatch) {
        if (take != candidate) return;
        if (event instanceof VideoRecordEvent.Start) {
            // A queued Start still describes actual pre-cut footage. Never use
            // it to turn a closed camera back on, even momentarily.
            candidate.start = at;
            Log.i(TAG, "video_start elapsed_ms=" + candidate.start);
            if (!finishIfExpired() && candidate.cut == Long.MAX_VALUE && gate.wanted() && foreground) {
                cameraText = "Recording";
                redraw();
            }
            return;
        }
        var finalized = (VideoRecordEvent.Finalize) event;
        // Finalize itself must never create proof of a pending cancellation.
        boolean cancelledPending = candidate.deadline.cancelledBeforeActivation();
        candidate.deadline.stop();
        long millis = finalized.getRecordingStats().getRecordedDurationNanos() / 1_000_000L;
        long cut = Math.min(at, candidate.cut);
        var clip = SessionTimeline.capturedClip(candidate.file, candidate.start, millis, cut);
        boolean accepted = !finalized.hasError()
                || (finalized.getError() == VideoRecordEvent.Finalize.ERROR_SOURCE_INACTIVE
                        && SessionTimeline.requestedCut(at, cutAtDispatch))
                || finalized.getError() == VideoRecordEvent.Finalize.ERROR_DURATION_LIMIT_REACHED;
        if (finalized.getError() == VideoRecordEvent.Finalize.ERROR_INSUFFICIENT_STORAGE) {
            // A readable prefix and CameraX stats can both end before the
            // actual camera cut. Never journal or publish a storage-failed
            // source. Export failure *after* verified capture can still retry.
            segmentMissing(candidate, MissingCause.STORAGE_FAILED, millis,
                    "Storage ran out before camera capture finished.");
        } else if (candidate.cameraFault) {
            segmentMissing(candidate, MissingCause.HARDWARE_FAILED, millis,
                    "The camera was interrupted during capture.");
        } else if (accepted && clip != null && candidate.file.length() > 0) {
            clips.add(clip);
        } else {
            Log.w(TAG, "local camera finalize status=" + finalized.getError());
            var cause = SessionTimeline.emptyFinalization(
                    finalized.getError() == VideoRecordEvent.Finalize.ERROR_NO_VALID_DATA,
                    cancelledPending, candidate.start, at, cutAtDispatch);
            segmentMissing(candidate, cause, millis, "A camera segment could not be verified.");
        }
        take = null;
        if (gate.wanted() && phase == Phase.CAPTURING) {
            note = "Camera recording stopped. Open the camera again only when ready.";
            disableCamera(); // explicit restart only, including resource or encoder failures
        }
        redraw();
        maybeExport();
    }

    private void markCut(long at) {
        if (take != null && take.cut == Long.MAX_VALUE) {
            take.cut = at;
            Log.i(TAG, "video_cut elapsed_ms=" + at);
        }
    }

    private void cutSegment() {
        if (take == null) return;
        markCut(elapsed());
        take.deadline.stop();
    }

    void finishRecording() {
        if (phase != Phase.CAPTURING) return;
        long at = elapsed();
        markCut(at); // Output padding must not change the actual camera boundary.
        stoppedMs = Math.max(100, at);
        phase = Phase.SAVING;
        microphone.finish(stoppedMs);
        releaseLockMic();
        micArmed = false;
        if (!micText.equals("Off")) micText = "Closing";
        disableCamera();
        cutSegment();
        if (stoppedMs == SessionTimeline.CAPTURE_LIMIT_MS) stopReason = "90-minute limit reached.";
        note = (stopReason.isEmpty() ? "" : stopReason + " ") + "Finishing and checking one local MP4…";
        redraw();
        maybeExport();
    }

    private void maybeExport() {
        if ((destroyed && detachedStop == null) || phase != Phase.SAVING || take != null ||
                (!destroyed && gate.closing()) || audioFile == null || exporter != null) return;
        if (videoFailure != null) {
            fail(videoFailure + " Incomplete files stay private on this device.");
            return;
        }
        if (clips.isEmpty() && !blackOnlyAllowed) {
            fail("No camera footage or microphone input was recorded.");
            return;
        }
        Log.i(TAG, "session_timeline_ms=" + stoppedMs);
        for (SessionTimeline.Part part : SessionTimeline.plan(stoppedMs, clips)) {
            Log.i(TAG, (part.black() ? "black " : "video ") + part.startMs + " " + part.endMs);
        }
        boolean acquired = false;
        String id = outputId;
        try {
            // Persist the stopped take before encoding. If a write fails, the raw sources
            // remain in private storage and this same attempt can be retried.
            if (!journaled) {
                store.writeReady(sessionDir, audioFile, stoppedMs, clips, outputId, portrait, blackOnlyAllowed);
                journaled = true;
            }
            if (destroyed) {
                // A stopped take finishes journaling even if its Activity vanished
                // before camera or WAV finalization. The new Activity offers Retry.
                transferStop(false, "The stopped take is still on this device. Retry save to add it to Library.");
                return;
            }
            if (!exportsInFlight.add(id)) {
                fail("This take is still finishing. Try again shortly.");
                return;
            }
            acquired = true;
            File alreadyCommitted = store.findSaved(id);
            if (alreadyCommitted != null) {
                exportsInFlight.remove(id);
                committed(alreadyCommitted);
                return;
            }
            File result = store.outputFor(id);
            exporter = SessionExport.start(host.getApplicationContext(), sessionDir, audioFile, stoppedMs, clips, portrait, result, (mp4, error) -> {
                exportsInFlight.remove(id);
                if (destroyed) {
                    if (error == null) store.clearCommittedDraft(sessionDir, id);
                    transferStop(error == null, error == null ? missingSource : error);
                    return;
                }
                if (error != null) { fail(error); return; }
                committed(mp4);
            });
        } catch (IOException | RuntimeException failure) {
            if (acquired) exportsInFlight.remove(id);
            Log.w(TAG, "Local MP4 could not be prepared", failure);
            fail("Could not save the local MP4. Check available space and try again.");
        }
    }

    private void committed(File mp4) {
        StopHandoff.publish(mp4.getName(), stoppedMs);
        store.clearCommittedDraft(sessionDir, mp4.getName());
        sessionDir = null;
        audioFile = null;
        outputId = null;
        canRetry = false;
        journaled = false;
        ready(stopReason.isEmpty() ? missingSource : stopReason);
    }

    private void fail(String error) {
        releaseLockMic();
        // Never show half-written output. A verified set of private sources can be retried.
        canRetry = retryable();
        String message = error + " No new MP4 saved." + (canRetry && !journaled ? " Keep the app open to retry." : "");
        if (!canRetry) StopHandoff.reportFailure(outputId, message);
        if (destroyed) {
            if (detachedStop != null) transferStop(false, message);
            return;
        }
        ready(message);
    }

    void retrySave() {
        if (phase != Phase.READY || !foreground || !canRetry || gate.closing() || sessionDir == null) return;
        canRetry = false;
        phase = Phase.SAVING;
        note = "Saving one local MP4…";
        redraw();
        maybeExport();
    }

    private void ready(String result) {
        exporter = null;
        microphone = null;
        phase = Phase.READY;
        micText = "Off";
        takeRotation = -1;
        note = result;
        host.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        redraw();
    }

}
