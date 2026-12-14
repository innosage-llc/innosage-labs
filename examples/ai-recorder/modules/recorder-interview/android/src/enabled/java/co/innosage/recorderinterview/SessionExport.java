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
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.List;

@UnstableApi
final class SessionExport {
    private static final String TAG = "RecorderInterview";
    private static final int LONG_EDGE = 1280, SHORT_EDGE = 720;
    // Standard cadence even while the physical camera is closed.
    private static final int BLACK_FRAME_RATE = 30;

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

        var speech = new EditedMediaItemSequence.Builder(Collections.singleton(C.TRACK_TYPE_AUDIO))
                .addItem(new EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(audio))).build())
                .build();
        var composition = new Composition.Builder(video.build(), speech)
                .setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
                .setEffects(new Effects(Collections.emptyList(), Collections.singletonList(
                        Presentation.createForWidthAndHeight(width, height, Presentation.LAYOUT_SCALE_TO_FIT))))
                .build();
        return startAttempt(context, sessionDirectory, durationMs, timeline, composition, result, outcome);
    }

    private static Transformer startAttempt(Context context, File sessionDirectory, long durationMs,
                                            List<SessionTimeline.Part> timeline, Composition composition,
                                            File result, Outcome outcome) throws IOException {
        File pending = new File(sessionDirectory, "composing.mp4");
        File finished = new File(sessionDirectory, "blackout-verified.mp4");
        if ((pending.exists() && !pending.delete()) || (finished.exists() && !finished.delete())) {
            throw new IOException("Could not clear incomplete composition");
        }
        var main = new Handler(Looper.getMainLooper());
        if (result.exists()) throw new IOException("Unique output name unavailable");
        var encoder = new DefaultEncoderFactory.Builder(context)
                .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder()
                        .setBitrate(7_000_000).setMaxBFrames(0).build())
                .setRequestedAudioEncoderSettings(new androidx.media3.transformer.AudioEncoderSettings.Builder()
                        .setProfile(MediaCodecInfo.CodecProfileLevel.AACObjectLC).setBitrate(96_000).build());
        long takeEndUs = durationMs * 1000L;
        var transformer = new Transformer.Builder(context)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setMuxerFactory(new RecorderCompatibleMuxer(takeEndUs))
                .setEncoderFactory(encoder.build())
                .addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition c, ExportResult r) {
                        new Thread(() -> {
                            String invalid;
                            try {
                                for(int attempt=0;attempt<2;attempt++){
                                    if(sessionDirectory.getUsableSpace()<2L*1024*1024)throw new IOException("Insufficient free space");
                                    try{
                                        PortableAvc.write(pending,finished,timeline,takeEndUs,attempt!=0);
                                        try {
                                            BlackoutVerifier.check(finished, timeline);
                                        } catch (BlackoutVerifier.NonUniform noisy) {
                                            if (attempt == 0) throw noisy;
                                            // We are now on the independent-frame attempt, not the ordinary encode.
                                            // Reuse the normalization scratch name only after that input is finished.
                                            if (!pending.delete()) throw new IOException("Could not clear temporary input");
                                            IndependentBlackRemux.repair(finished, pending, timeline, takeEndUs);
                                            BlackoutVerifier.check(pending, timeline);
                                            if (!finished.delete() || !pending.renameTo(finished))
                                                throw new IOException("Could not finalize verified privacy frames");
                                            Log.i(TAG,"Verified independent privacy pictures on the original clock");
                                        }
                                        break;
                                    }catch(IOException|RuntimeException rejected){
                                        // A codec may ignore a sync request or emit a different profile.
                                        // One independent/intra retry. Never rerun capture or replace a held source.
                                        if(attempt==1||sessionDirectory.getUsableSpace()<2L*1024*1024)throw rejected;
                                        if(finished.exists()&&!finished.delete())throw new IOException("Could not clear temporary export");
                                        Log.w(TAG,"Retrying the local AVC encoder with independent frames");
                                    }
                                }
                                invalid = verify(finished, durationMs);
                                if (invalid == null && (result.exists() || !finished.renameTo(result)))
                                    invalid = "Could not commit the MP4. Check available space and try again.";
                            } catch (IOException | RuntimeException error) {
                                Log.w(TAG,"Portable export failed: "+error.getClass().getSimpleName());
                                invalid = sessionDirectory.getUsableSpace()<2L*1024*1024
                                    ? "Not enough free space. Free some storage and retry this saved take."
                                    : "Could not finish the compatible local MP4 (AR-MP4-COMPAT). Your take is retained.";
                            } finally { pending.delete(); finished.delete(); }
                            final String failure=invalid;
                            main.post(()->outcome.complete(failure==null?result:null,failure));
                        }, "recorder-portable-export").start();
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

    // Only for an output CameraX flagged as a storage failure. The full
    // composition and blackout checks still run before any movie is published.
    static boolean readableVideo(File file, long requiredMs) {
        if (file.length() == 0 || requiredMs <= 0) return false;
        var extractor = new MediaExtractor();
        try {
            extractor.setDataSource(file.getAbsolutePath());
            int video = -1;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                String mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME);
                if (mime == null || !mime.startsWith("video/")) continue;
                if (video != -1) return false;
                video = i;
            }
            if (video < 0) return false;
            MediaFormat track = extractor.getTrackFormat(video);
            int fps = track.containsKey(MediaFormat.KEY_FRAME_RATE) ? track.getInteger(MediaFormat.KEY_FRAME_RATE) : 30;
            if (fps < 15 || fps > 120 || !track.containsKey(MediaFormat.KEY_DURATION)) return false;
            var coverage = new SessionTimeline.VideoCoverage(requiredMs, track.getLong(MediaFormat.KEY_DURATION), fps);
            extractor.selectTrack(video);
            int samples = 0;
            ByteBuffer buffer = ByteBuffer.allocateDirect(1 << 20);
            do {
                long pts = extractor.getSampleTime(), bytes = extractor.getSampleSize();
                if (pts < 0 || bytes <= 0 || bytes > (4 << 20)) return false;
                if (samples == 0 && (extractor.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) == 0) return false;
                if (bytes > buffer.capacity()) buffer = ByteBuffer.allocateDirect(4 << 20);
                buffer.clear();
                if (extractor.readSampleData(buffer, 0) != bytes) return false;
                coverage.add(pts);
                samples++;
            } while (extractor.advance());
            if (!coverage.complete()) return false;
            try (var reader = new MediaMetadataRetriever()) {
                reader.setDataSource(file.getAbsolutePath());
                // A closest-time lookup can return the same surviving picture
                // twice. Require distinct indexed endpoints of the sampled track.
                if (Integer.parseInt(reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT))
                        != samples) return false;
                for (int index : new int[] {0, samples - 1}) {
                    Bitmap frame = reader.getFrameAtIndex(index);
                    if (frame == null) return false;
                    frame.recycle();
                }
                return true;
            }
        } catch (RuntimeException | IOException invalid) {
            return false;
        } finally { extractor.release(); }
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
                if (MimeTypes.VIDEO_H264.equals(mime) && PortableAvc.baselineSps(track)) video++;
                if (MimeTypes.AUDIO_AAC.equals(mime) && PortableRules.aacLc(track.getByteBuffer("csd-0")) && PortableAvc.integer(track,MediaFormat.KEY_SAMPLE_RATE,0) == 48_000
                        && PortableAvc.integer(track,MediaFormat.KEY_CHANNEL_COUNT,0) == 1) audio++;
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
