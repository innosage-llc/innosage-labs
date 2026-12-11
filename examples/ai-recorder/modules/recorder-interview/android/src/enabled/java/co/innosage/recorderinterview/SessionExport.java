package co.innosage.recorderinterview;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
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

    interface Outcome { void complete(File mp4, String error); }

    static Transformer start(Context context, File sessionDirectory, File audio, long durationMs,
                             List<SessionTimeline.Segment> recordings, File result, Outcome outcome)
            throws IOException {
        boolean portrait = isPortrait(recordings);
        int width = portrait ? SHORT_EDGE : LONG_EDGE;
        int height = portrait ? LONG_EDGE : SHORT_EDGE;
        File black = blackSource(sessionDirectory, width, height);
        var video = new EditedMediaItemSequence.Builder(Collections.singleton(C.TRACK_TYPE_VIDEO));
        for (SessionTimeline.Part part : SessionTimeline.plan(durationMs, recordings)) {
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
            if (part.black()) item.setFrameRate(30);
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
        if (pending.exists() && !pending.delete()) throw new IOException("Could not clear incomplete composition");
        if (result.exists()) throw new IOException("Unique output name unavailable");
        var encoder = new DefaultEncoderFactory.Builder(context)
                .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder()
                        .setBitrate(5_000_000)
                        .setBitrateMode(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR)
                        .build())
                .build();
        var transformer = new Transformer.Builder(context)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setMuxerFactory(new RecorderCompatibleMuxer(durationMs * 1000L))
                .setEncoderFactory(encoder)
                .addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition c, ExportResult r) {
                        String invalid = verify(pending, durationMs);
                        if (invalid != null || result.exists() || !pending.renameTo(result)) {
                            pending.delete();
                            outcome.complete(null, invalid == null ? "Could not commit the MP4." : invalid);
                        } else {
                            outcome.complete(result, null);
                        }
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

    private static String verify(File file, long duration) {
        int video = 0, audio = 0;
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
                if (MimeTypes.VIDEO_H264.equals(mime)) video++;
                if (MimeTypes.AUDIO_AAC.equals(mime)) audio++;
            }
            // MediaExtractor uses the AAC media mime, not the encoded codec-string name.
            if (video != 1 || audio != 1 || extractor.getTrackCount() != 2) {
                return "MP4 did not contain one AVC and one AAC track.";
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
}
