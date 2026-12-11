package co.innosage.recorderinterview;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.EncoderSelector;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;
import com.google.common.collect.ImmutableList;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

@UnstableApi
final class SessionExport {
    private static final String TAG = "RecorderInterview";
    private static final int LONG_EDGE = 1280, SHORT_EDGE = 720;
    // A solid-black image does not need a 30 Hz picture cadence. Separate timestamps
    // preserve elapsed time and a normal, seekable video track through every gap.
    private static final int BLACK_FRAME_RATE = 6;

    interface Outcome { void complete(File mp4, String error); }

    static Transformer start(Context context, File sessionDirectory, File audio, long durationMs,
                             List<SessionTimeline.Segment> recordings, boolean portrait, File result, Outcome outcome)
            throws IOException {
        int width = portrait ? SHORT_EDGE : LONG_EDGE;
        int height = portrait ? LONG_EDGE : SHORT_EDGE;
        File black = blackSource(sessionDirectory, width, height);
        var video = new EditedMediaItemSequence.Builder(Collections.singleton(C.TRACK_TYPE_VIDEO));
        var timeline = SessionTimeline.plan(durationMs, recordings);
        for (SessionTimeline.Part part : timeline) {
            if (part.black()) {
                video.addItem(blackItem(black, part.durationMs()));
                continue;
            }
            var media = new MediaItem.Builder().setUri(Uri.fromFile(part.file)).setClippingConfiguration(
                    new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(part.sourceOffsetMs)
                            .setEndPositionMs(part.sourceOffsetMs + part.durationMs()).build()).build();
            video.addItem(new EditedMediaItem.Builder(media).setRemoveAudio(true).build());
        }
        var seed = BlackoutSeed.plan(durationMs, timeline);
        if (seed != null) video.addItem(blackItem(black, BlackoutSeed.LENGTH_MS));
        var speech = new EditedMediaItemSequence.Builder(Collections.singleton(C.TRACK_TYPE_AUDIO))
                .addItem(new EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(audio))).build())
                .build();
        var composition = new Composition.Builder(video.build(), speech)
                .setEffects(new Effects(Collections.emptyList(), Collections.singletonList(
                        Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT))))
                .build();
        return startAttempt(context, sessionDirectory, durationMs, timeline, seed, composition, result, outcome, false);
    }

    private static Transformer startAttempt(Context context, File sessionDirectory, long durationMs,
                                            List<SessionTimeline.Part> timeline, BlackoutSeed seed, Composition composition,
                                            File result, Outcome outcome, boolean software) throws IOException {
        File pending = new File(sessionDirectory, "composing.mp4");
        File finished = new File(sessionDirectory, "blackout-verified.mp4");
        if ((pending.exists() && !pending.delete()) || (finished.exists() && !finished.delete())) {
            throw new IOException("Could not clear incomplete composition");
        }
        var main = new Handler(Looper.getMainLooper());
        if (result.exists()) throw new IOException("Unique output name unavailable");
        var encoder = new DefaultEncoderFactory.Builder(context)
                .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder()
                        .setBitrate(5_000_000)
                        .setBitrateMode(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR)
                        // Black may replace entire access units; camera samples must not
                        // refer across those boundaries to a frame that has been replaced.
                        .setiFrameIntervalSeconds(0f)
                        .setMaxBFrames(0)
                        .build());
        if (software) encoder.setVideoEncoderSelector(SessionExport::softwareEncoders);
        long takeEndUs = durationMs * 1000L;
        var transformer = new Transformer.Builder(context)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setMuxerFactory(new RecorderCompatibleMuxer(seed == null ? takeEndUs : seed.endUs()))
                .setEncoderFactory(encoder.build())
                .addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition c, ExportResult r) {
                        new Thread(() -> {
                            String invalid;
                            boolean retryWithSoftware = false;
                            try {
                                File complete = pending;
                                if (seed != null) {
                                    // The composition is scratch only. The remux discards the
                                    // whole seed and ends both tracks on the original take clock.
                                    BlackoutMuxer.finish(pending, finished, timeline, takeEndUs, seed);
                                    complete = finished;
                                }
                                invalid = verify(complete, durationMs, timeline);
                                if (invalid == null && (result.exists() || !complete.renameTo(result))) {
                                    invalid = "Could not commit the MP4. Check available space and try again.";
                                } else if (invalid == null && seed != null) {
                                    Log.i(TAG, "mp4_black_seed_verified source=" + (software ? "software" : "default"));
                                }
                            } catch (BlackoutMuxer.CodecCompatibilityException incompatible) {
                                Log.w(TAG, "MP4 encoder verification failed: " + incompatible.getMessage() +
                                        " source=" + (software ? "software" : "default"));
                                invalid = "Could not safely encode the black intervals (" + incompatible.getMessage() + ").";
                                retryWithSoftware = !software;
                            } catch (IOException | RuntimeException error) {
                                Log.w(TAG, "MP4 validation/remux failed: " + error.getClass().getSimpleName());
                                invalid = "Could not verify the local MP4 (AR-MP4-VERIFY).";
                            } finally {
                                pending.delete();
                                finished.delete();
                            }
                            final String failure = invalid;
                            final boolean tryFallback = retryWithSoftware;
                            main.post(() -> {
                                if (tryFallback && !softwareEncoders(MimeTypes.VIDEO_H264).isEmpty()) {
                                    try {
                                        // At most one compatibility retry, still on the same
                                        // private stopped sources; no second writer/sensor session.
                                        startAttempt(context, sessionDirectory, durationMs, timeline, seed, composition,
                                                result, outcome, true);
                                        return;
                                    } catch (IOException | RuntimeException unavailable) {
                                        Log.w(TAG, "MP4 software encoder could not start: " +
                                                unavailable.getClass().getSimpleName());
                                    }
                                }
                                outcome.complete(failure == null ? result : null, failure);
                            });
                        }, "recorder-blackout-remux").start();
                    }
                    @Override public void onError(Composition c, ExportResult r, ExportException error) {
                        pending.delete();
                        Log.w(TAG, "MP4 composition failed, code=" + error.errorCode);
                        outcome.complete(null, "Could not create the local MP4 (AR-MP4-ENCODE).");
                    }
                }).build();
        transformer.start(composition, pending.getAbsolutePath());
        return transformer;
    }

    private static EditedMediaItem blackItem(File black, long durationMs) {
        var media = new MediaItem.Builder().setUri(Uri.fromFile(black)).setMimeType(MimeTypes.IMAGE_PNG)
                .setImageDurationMs(durationMs).build();
        return new EditedMediaItem.Builder(media).setRemoveAudio(true).setFrameRate(BLACK_FRAME_RATE).build();
    }

    private static ImmutableList<MediaCodecInfo> softwareEncoders(String mime) {
        var list = ImmutableList.<MediaCodecInfo>builder();
        for (var codec : EncoderSelector.DEFAULT.selectEncoderInfos(mime)) {
            if (Build.VERSION.SDK_INT >= 29 ? codec.isSoftwareOnly() :
                    codec.getName().toLowerCase(Locale.ROOT).startsWith("omx.google.")) {
                list.add(codec);
            }
        }
        return list.build();
    }

    private static File blackSource(File directory, int width, int height) throws IOException {
        // A single generated black image is reused for every gap; it never touches the camera.
        File file = new File(directory, "synthetic-black.png");
        Bitmap black = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        try (FileOutputStream out = new FileOutputStream(file)) {
            black.eraseColor(Color.BLACK);
            if (!black.compress(Bitmap.CompressFormat.PNG, 100, out)) {
                throw new IOException("Could not encode generated black");
            }
        } finally { black.recycle(); }
        return file;
    }

    static long duration(File file) {
        try (var metadata = new MediaMetadataRetriever()) {
            metadata.setDataSource(file.getAbsolutePath());
            return Long.parseLong(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
        } catch (RuntimeException | IOException invalid) {
            return 0;
        }
    }

    private static String verify(File file, long duration, List<SessionTimeline.Part> timeline) {
        int video = 0, audio = 0, videoIndex = -1;
        var extractor = new MediaExtractor();
        try {
            extractor.setDataSource(file.getAbsolutePath());
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat track = extractor.getTrackFormat(i);
                String mime = track.getString(MediaFormat.KEY_MIME);
                if (!track.containsKey(MediaFormat.KEY_DURATION)
                        || Math.abs(track.getLong(MediaFormat.KEY_DURATION) - duration * 1000L) > 140_000L) {
                    return "An MP4 track ended outside the elapsed take.";
                }
                if (MimeTypes.VIDEO_H264.equals(mime)) { video++; videoIndex = i; }
                if (MimeTypes.AUDIO_AAC.equals(mime)) audio++;
            }
            // MediaExtractor uses the AAC media mime, not the encoded codec-string name.
            if (video != 1 || audio != 1 || extractor.getTrackCount() != 2) {
                return "MP4 did not contain one AVC and one AAC track.";
            }
            if (!verifyBlackoutKeyframes(extractor, videoIndex, timeline)) {
                return "Encoder did not keep the black intervals independent. Retry on a supported encoder.";
            }
        } catch (RuntimeException | IOException invalid) {
            return "MP4 could not be opened locally.";
        } finally { extractor.release(); }
        try (var metadata = new MediaMetadataRetriever()) {
            metadata.setDataSource(file.getAbsolutePath());
            long found = Long.parseLong(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            if (Math.abs(found - duration) > 200) return "MP4 duration differs from the interview clock.";
        } catch (RuntimeException | IOException invalid) {
            return "MP4 duration could not be verified.";
        }
        return null;
    }

    private static boolean verifyBlackoutKeyframes(MediaExtractor extractor, int track,
                                                   List<SessionTimeline.Part> timeline) {
        extractor.selectTrack(track);
        // Exact planned PTS is in milliseconds; tolerate only sub-millisecond
        // representational rounding, never a full camera frame of holdover.
        final long toleranceUs = 999L;
        for (SessionTimeline.Part part : timeline) {
            if (!part.black()) continue;
            long start = part.startMs * 1000L;
            long end = part.endMs * 1000L;
            extractor.seekTo(Math.max(0L, start - toleranceUs), MediaExtractor.SEEK_TO_NEXT_SYNC);
            long first = extractor.getSampleTime();
            if (first < start - toleranceUs || first >= end || first > start + toleranceUs) return false;
            while (extractor.getSampleTime() >= 0 && extractor.getSampleTime() < end) {
                if ((extractor.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) == 0) return false;
                extractor.advance();
            }
        }
        return true;
    }

}
