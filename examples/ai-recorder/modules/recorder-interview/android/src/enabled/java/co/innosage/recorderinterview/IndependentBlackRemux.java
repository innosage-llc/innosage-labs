package co.innosage.recorderinterview;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.List;

/**
 * Last-resort treatment of rounding noise produced even by an all-intra encoder.
 * No synthetic tail or vendor thumbnail. Use only a proven independent black picture
 * taken FROM a generated privacy interval in THIS SAME output, with identical SPS/PPS.
 * Refuse mixed/predictive camera samples: replacing a reference across a live span is unsafe.
 */
final class IndependentBlackRemux {
    private static final int MAX_PROBES = 16;
    static void repair(File source, File output, List<SessionTimeline.Part> timeline, long endUs) throws IOException {
        var video = new MediaExtractor();
        var audio = new MediaExtractor();
        MediaMuxer mux = null;
        try {
            video.setDataSource(source.getAbsolutePath());
            audio.setDataSource(source.getAbsolutePath());
            int vi = index(video, "video/avc"), ai = index(audio, "audio/mp4a-latm");
            MediaFormat vf = video.getTrackFormat(vi);
            if (!PortableAvc.baselineSps(vf)) throw new IOException("Unrecognized AVC configuration");
            video.selectTrack(vi);
            audio.selectTrack(ai);
            var packet = ByteBuffer.allocateDirect(2 * 1024 * 1024);
            var aac = ByteBuffer.allocateDirect(65536);
            ByteBuffer black = provenBlack(video, vf, timeline, packet);
            video.seekTo(0, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            mux = new MediaMuxer(output.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            mux.setOrientationHint(PortableAvc.integer(vf, MediaFormat.KEY_ROTATION, 0));
            int ov = mux.addTrack(vf), oa = mux.addTrack(audio.getTrackFormat(ai));
            mux.start();
            int pi = 0;
            var sample = new MediaCodec.BufferInfo();
            while (video.getSampleTime() >= 0) {
                long t = video.getSampleTime();
                while (pi < timeline.size() && t >= timeline.get(pi).endMs * 1000L) pi++;
                if (pi >= timeline.size() || t < timeline.get(pi).startMs * 1000L)
                    throw new IOException("AVC time outside the take");
                audioThrough(audio, mux, oa, aac, t);
                boolean paused = timeline.get(pi).black();
                int size;
                ByteBuffer bytes;
                if (paused) {
                    bytes = black.duplicate();
                    size = bytes.remaining();
                } else {
                    packet.clear();
                    size = video.readSampleData(packet, 0);
                    if (size < 1 || (video.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) == 0 ||
                            !isIdr(packet, size)) throw new IOException("Live frame is not independent");
                    bytes = packet;
                }
                sample.set(0, size, t, MediaCodec.BUFFER_FLAG_KEY_FRAME);
                mux.writeSampleData(ov, bytes, sample);
                video.advance();
            }
            audioThrough(audio, mux, oa, aac, endUs - 1);
            sample.set(0, 0, endUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            mux.writeSampleData(ov, ByteBuffer.allocateDirect(0), sample);
            mux.stop();
        } finally {
            video.release();
            audio.release();
            if (mux != null) mux.release();
        }
    }

    private static ByteBuffer provenBlack(MediaExtractor video, MediaFormat vf, List<SessionTimeline.Part> spans,
                                           ByteBuffer packet) throws IOException {
        int checks = 0;
        for (var span : spans) {
            if (!span.black()) continue;
            long start = span.startMs * 1000L, end = span.endMs * 1000L;
            video.seekTo(start, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            int local = 0;
            for (long t; (t = video.getSampleTime()) >= 0 && t < end; video.advance()) {
                if (t < start || (video.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) == 0) continue;
                if (++local > 4 || checks >= MAX_PROBES) break;
                packet.clear();
                int size = video.readSampleData(packet, 0);
                if (size <= 0 || size > 128 * 1024 || !isIdr(packet, size)) continue;
                var candidate = packet.duplicate();
                candidate.position(0).limit(size);
                checks++;
                if (AvcBlackSample.verify(vf, candidate) == AvcBlackSample.Proof.BLACK) {
                    var copy = ByteBuffer.allocateDirect(size);
                    copy.put(candidate.duplicate()).flip();
                    return copy;
                }
            }
        }
        throw new IOException("No verified independent generated picture");
    }

    /** Android extractors expose either Annex B or length-prefixed AVC. */
    private static boolean isIdr(ByteBuffer packet, int size) {
        if (size > packet.capacity() || size < 5) return false;
        ByteBuffer b = packet.duplicate();
        b.position(0).limit(size);
        boolean annex = b.get(0) == 0 && b.get(1) == 0 &&
                (b.get(2) == 1 || (b.get(2) == 0 && b.get(3) == 1));
        if (annex) {
            for (int i = 2; i + 1 < size; i++) {
                if (b.get(i) != 1 || b.get(i-1) != 0 || b.get(i-2) != 0) continue;
                int type = b.get(i+1) & 31;
                if (type >= 1 && type <= 5) return type == 5;
            }
        } else {
            for (int i = 0; i + 5 <= size;) {
                int n = b.getInt(i);
                if (n < 1 || n > size - i - 4) return false;
                int type = b.get(i + 4) & 31;
                if (type >= 1 && type <= 5) return type == 5;
                i += 4 + n;
            }
        }
        return false;
    }
    private static int index(MediaExtractor e, String mime) throws IOException {
        for (int i = 0; i < e.getTrackCount(); i++)
            if (mime.equals(e.getTrackFormat(i).getString(MediaFormat.KEY_MIME))) return i;
        throw new IOException("Missing track");
    }
    private static void audioThrough(MediaExtractor a, MediaMuxer mux, int track, ByteBuffer b, long upto)
            throws IOException {
        while (a.getSampleTime() >= 0 && a.getSampleTime() <= upto) {
            b.clear();
            int n = a.readSampleData(b, 0);
            if (n <= 0) throw new IOException("Invalid audio sample");
            var info = new MediaCodec.BufferInfo();
            info.set(0, n, a.getSampleTime(), 0);
            mux.writeSampleData(track, b, info);
            a.advance();
        }
    }
}
