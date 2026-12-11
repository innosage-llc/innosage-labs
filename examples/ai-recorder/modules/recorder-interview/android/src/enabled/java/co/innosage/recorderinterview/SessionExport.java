package co.innosage.recorderinterview;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.List;

@UnstableApi
final class SessionExport {
    private static final int LONG_EDGE = 1280, SHORT_EDGE = 720;
    // A solid-black image does not need a 30 Hz picture cadence. Separate timestamps
    // preserve elapsed time and a normal, seekable video track through every gap.
    private static final int BLACK_FRAME_RATE = 6;

    interface Outcome { void complete(File mp4, String error); }

    static Transformer start(Context context, File sessionDirectory, File audio, long durationMs,
                             List<SessionTimeline.Segment> recordings, File result, Outcome outcome)
            throws IOException {
        boolean portrait = isPortrait(recordings);
        int width = portrait ? SHORT_EDGE : LONG_EDGE;
        int height = portrait ? LONG_EDGE : SHORT_EDGE;
        File black = blackSource(sessionDirectory, width, height);
        var video = new EditedMediaItemSequence.Builder(Collections.singleton(C.TRACK_TYPE_VIDEO));
        var timeline = SessionTimeline.plan(durationMs, recordings);
        for (SessionTimeline.Part part : timeline) {
            MediaItem media;
            if (part.black()) {
                media = new MediaItem.Builder().setUri(Uri.fromFile(black)).setMimeType(MimeTypes.IMAGE_PNG)
                        .setImageDurationMs(part.durationMs()).build();
            } else {
                media = new MediaItem.Builder().setUri(Uri.fromFile(part.file)).setClippingConfiguration(
                        new MediaItem.ClippingConfiguration.Builder().setStartPositionMs(part.sourceOffsetMs)
                                .setEndPositionMs(part.sourceOffsetMs + part.durationMs()).build()).build();
            }
            var item = new EditedMediaItem.Builder(media).setRemoveAudio(true);
            if (part.black()) item.setFrameRate(BLACK_FRAME_RATE);
            video.addItem(item.build());
        }
        var speech = new EditedMediaItemSequence.Builder(Collections.singleton(C.TRACK_TYPE_AUDIO))
                .addItem(new EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(audio))).build())
                .build();
        var composition = new Composition.Builder(video.build(), speech)
                .setEffects(new Effects(Collections.emptyList(), Collections.singletonList(
                        Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT))))
                .build();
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
                        // Inter-frame prediction can leave quantization specks from the camera
                        // in an otherwise black image until the next key frame. The isolated
                        // verification build chooses independent samples over maximum compression.
                        .setiFrameIntervalSeconds(0f)
                        .setMaxBFrames(0)
                        .build())
                .build();
        var transformer = new Transformer.Builder(context)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setMuxerFactory(new RecorderCompatibleMuxer(durationMs * 1000L))
                .setEncoderFactory(encoder)
                .addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition c, ExportResult r) {
                        new Thread(() -> {
                            String invalid;
                            try {
                                invalid = verify(pending, durationMs, timeline);
                                if (invalid == null && timeline.stream().anyMatch(SessionTimeline.Part::black)) {
                                    BlackoutMuxer.finish(pending, finished, timeline, durationMs * 1000L);
                                    invalid = verify(finished, durationMs, timeline);
                                }
                                File complete = finished.isFile() ? finished : pending;
                                if (invalid == null && (result.exists() || !complete.renameTo(result))) {
                                    invalid = "Could not commit the MP4.";
                                }
                            } catch (IOException | RuntimeException error) {
                                android.util.Log.w("RecorderInterview", "Blackout validation/remux failed", error);
                                invalid = "Could not verify the black intervals in the local MP4.";
                            } finally {
                                pending.delete();
                                finished.delete();
                            }
                            final String failure = invalid;
                            main.post(() -> outcome.complete(failure == null ? result : null, failure));
                        }, "recorder-blackout-remux").start();
                    }
                    @Override public void onError(Composition c, ExportResult r, ExportException error) {
                        pending.delete();
                        android.util.Log.w("RecorderInterview", "MP4 composition failed, code=" + error.errorCode);
                        outcome.complete(null, "Could not create the local MP4.");
                    }
                }).build();
        transformer.start(composition, pending.getAbsolutePath());
        return transformer;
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

    private static boolean isPortrait(List<SessionTimeline.Segment> recordings) {
        if (recordings.isEmpty()) return false;
        try (var metadata = new MediaMetadataRetriever()) {
            metadata.setDataSource(recordings.get(0).file.getAbsolutePath());
            int w = Integer.parseInt(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int h = Integer.parseInt(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            String angle = metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION);
            boolean rotated = angle != null && Integer.parseInt(angle) % 180 != 0;
            return (h > w) != rotated;
        } catch (RuntimeException | IOException invalid) {
            return false;
        }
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
