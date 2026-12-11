package co.innosage.recorderinterview;

import java.nio.ByteBuffer;

/** Bitstream contract rather than MediaCodec's requested or advertised format. */
final class PortableRules {
    static boolean constrainedBaseline(ByteBuffer sps) {
        if (sps == null) return false;
        for (int p = sps.position(); p + 3 < sps.limit(); p++) {
            boolean isStart = p == sps.position() ||
                    (p >= 3 && sps.get(p - 1) == 1 && sps.get(p - 2) == 0 && sps.get(p - 3) == 0);
            if (isStart && (sps.get(p) & 31) == 7) {
                int profile = sps.get(p + 1) & 255, flags = sps.get(p + 2) & 255, level = sps.get(p + 3) & 255;
                return profile == 66 && (flags & 0x40) != 0 && level > 0 && level <= 31;
            }
        }
        return false;
    }
    static boolean aacLc(ByteBuffer asc) {
        return asc != null && asc.remaining() >= 2 && ((asc.get(asc.position()) & 255) >>> 3) == 2;
    }
    // At most one original picture per 30fps slot per live span. Separate privacy boundary
    // timestamps are never quantized or elided, even for sub-frame camera startup/shutdown.
    static long activeSlot(long ptsUs, long startMs) {
        return Math.max(0L, ((ptsUs - startMs * 1000L) * 30L + 500_000L) / 1_000_000L);
    }
}
