package co.innosage.recorderinterview;

import android.graphics.Bitmap;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.media.MediaMuxer;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.List;

/** Remuxes independent AVC samples; a blackout never reuses pixels from a camera sample. */
final class BlackoutMuxer {
    private static final long BLACK_SAMPLE_STEP_US = 500_000L;
    private static final int MAX_BLACK_PROBES = 16;
    static final class CodecCompatibilityException extends IOException {
        CodecCompatibilityException(String code) { super(code); }
    }

    static void finish(File source, File destination, List<SessionTimeline.Part> timeline, long endUs,
                       BlackoutSeed seed) throws IOException {
        var video = new MediaExtractor();
        var audio = new MediaExtractor();
        MediaMuxer muxer = null;
        try {
            video.setDataSource(source.getAbsolutePath());
            audio.setDataSource(source.getAbsolutePath());
            int videoIndex = find(video, "video/avc");
            int audioIndex = find(audio, "audio/mp4a-latm");
            MediaFormat videoFormat = video.getTrackFormat(videoIndex);
            video.selectTrack(videoIndex);
            audio.selectTrack(audioIndex);
            ByteBuffer black = verifiedBlack(source, video, seed);
            video.seekTo(0, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);

            muxer = new MediaMuxer(destination.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            int rotation = videoFormat.containsKey(MediaFormat.KEY_ROTATION)
                    ? videoFormat.getInteger(MediaFormat.KEY_ROTATION) : 0;
            muxer.setOrientationHint((rotation % 360 + 360) % 360);
            int outputAudio = muxer.addTrack(audio.getTrackFormat(audioIndex));
            int outputVideo = muxer.addTrack(videoFormat);
            muxer.start();
            var buffer = ByteBuffer.allocateDirect(2 * 1024 * 1024);
            var speech = ByteBuffer.allocateDirect(64 * 1024);
            for (SessionTimeline.Part part : timeline) {
                long from = part.startMs * 1000L, to = part.endMs * 1000L;
                if (part.black()) {
                    for (long pts = from; pts < to; pts += BLACK_SAMPLE_STEP_US) {
                        audioThrough(audio, muxer, outputAudio, speech, pts);
                        var info = new MediaCodec.BufferInfo();
                        info.set(0, black.capacity(), pts, MediaCodec.BUFFER_FLAG_KEY_FRAME);
                        black.position(0);
                        muxer.writeSampleData(outputVideo, black, info);
                    }
                }
                long time;
                while ((time = video.getSampleTime()) >= 0 && time < to) {
                    if (!part.black()) {
                        if (time < from) throw new IOException("Camera sample falls outside the planned span");
                        if ((video.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) == 0) {
                            throw new CodecCompatibilityException("AR-VIDEO-KEYFRAME");
                        }
                        audioThrough(audio, muxer, outputAudio, speech, time);
                        copy(video, muxer, outputVideo, buffer, MediaCodec.BUFFER_FLAG_KEY_FRAME);
                    }
                    video.advance();
                }
            }
            audioThrough(audio, muxer, outputAudio, speech, endUs - 1);
            // MP4 duration extends the last black sample to the original user's Stop, not a codec-frame estimate.
            var eos = new MediaCodec.BufferInfo();
            eos.set(0, 0, endUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            muxer.writeSampleData(outputVideo, ByteBuffer.allocateDirect(0), eos);
            muxer.stop();
        } finally {
            video.release();
            audio.release();
            if (muxer != null) muxer.release();
        }
    }

    private static int find(MediaExtractor extractor, String mime) throws IOException {
        for (int i = 0; i < extractor.getTrackCount(); i++) {
            if (mime.equals(extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME))) return i;
        }
        throw new IOException("Missing required track: " + mime);
    }

    private static ByteBuffer verifiedBlack(File source, MediaExtractor video, BlackoutSeed seed)
            throws IOException {
        int checked = 0;
        ByteBuffer best = null;
        try (var reader = new MediaMetadataRetriever()) {
            reader.setDataSource(source.getAbsolutePath());
            // The original video may only have a 5ms head or 153ms tail, with no reliably
            // decodable black access unit inside either interval. The encoder-only runway uses
            // the very same AVC track/SPS/PPS, and never takes pixels from any camera span.
            video.seekTo(seed.startUs(), MediaExtractor.SEEK_TO_NEXT_SYNC);
            for (long pts = video.getSampleTime();
                 pts >= 0 && pts < seed.endUs() && checked < MAX_BLACK_PROBES;
                 video.advance(), pts = video.getSampleTime()) {
                long size = video.getSampleSize();
                if (!seed.contains(pts) || (video.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) == 0 ||
                        size <= 0 || size >= 128 * 1024 || (best != null && size >= best.capacity())) continue;
                checked++;
                Bitmap frame = reader.getFrameAtTime(pts, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                if (frame == null) continue;
                boolean black;
                try { black = isBlack(frame); } finally { frame.recycle(); }
                if (black) {
                    var sample = ByteBuffer.allocateDirect(Math.toIntExact(size));
                    if (video.readSampleData(sample, 0) != size) throw new IOException("Truncated black frame");
                    best = sample;
                }
            }
        }
        if (best == null) throw new CodecCompatibilityException("AR-BLACK-SEED");
        return best;
    }

    private static boolean isBlack(Bitmap frame) {
        int w = frame.getWidth(), h = frame.getHeight();
        int[] row = new int[w];
        for (int y = 0; y < h; y++) {
            frame.getPixels(row, 0, w, 0, y, w, 1);
            for (int pixel : row) if ((pixel & 0x00ff_ffff) != 0) return false;
        }
        return true;
    }

    private static void audioThrough(MediaExtractor audio, MediaMuxer muxer, int track, ByteBuffer buffer, long limit)
            throws IOException {
        long time;
        while ((time = audio.getSampleTime()) != -1L && time <= limit) {
            // This track can start with an AAC preroll packet before the movie's
            // first presentation time. Android's muxer requires nonnegative PTS.
            if (time >= 0) copy(audio, muxer, track, buffer, 0);
            audio.advance();
        }
    }

    private static void copy(MediaExtractor in, MediaMuxer out, int track, ByteBuffer buffer, int flags)
            throws IOException {
        if (in.getSampleSize() > buffer.capacity()) throw new IOException("Encoded sample exceeds the remux buffer");
        buffer.clear();
        int bytes = in.readSampleData(buffer, 0);
        if (bytes <= 0) throw new IOException("Encoded sample is empty");
        var info = new MediaCodec.BufferInfo();
        info.set(0, bytes, in.getSampleTime(), flags);
        out.writeSampleData(track, buffer, info);
    }
}
