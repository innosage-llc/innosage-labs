package co.innosage.recorderinterview;

import android.graphics.ImageFormat;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaFormat;
import android.os.Build;
import android.os.SystemClock;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Locale;

/** Verify the exact independent AVC access unit, not a platform-selected RGB thumbnail. */
final class AvcBlackSample {
    private static final String AVC = "video/avc";
    private static final long TIMEOUT_MS = 2_000;
    enum Proof { BLACK, NOT_BLACK, UNAVAILABLE }

    static Proof verify(MediaFormat track, ByteBuffer sample) {
        try {
            // Prefer Android's portable software decoder to avoid the vendor preview/render path.
            for (var info : new MediaCodecList(MediaCodecList.ALL_CODECS).getCodecInfos()) {
                if (info.isEncoder() || !isSoftware(info) || !supports(info, AVC)) continue;
                var proof = decode(track, sample, info.getName());
                if (proof != Proof.UNAVAILABLE) return proof;
            }
            return decode(track, sample, null);
        } catch (RuntimeException unsupported) {
            return Proof.UNAVAILABLE;
        }
    }

    static boolean supports(MediaCodecInfo codec, String mime) {
        for (var item : codec.getSupportedTypes()) if (item.equalsIgnoreCase(mime)) return true;
        return false;
    }

    static boolean isSoftware(MediaCodecInfo codec) {
        if (Build.VERSION.SDK_INT >= 29) return codec.isSoftwareOnly() && !codec.isAlias();
        String name = codec.getName().toLowerCase(Locale.ROOT);
        return name.startsWith("omx.google.") || name.startsWith("c2.android.");
    }

    private static Proof decode(MediaFormat track, ByteBuffer sample, String codecName) {
        MediaCodec codec = null;
        try {
            int w = track.getInteger(MediaFormat.KEY_WIDTH), h = track.getInteger(MediaFormat.KEY_HEIGHT);
            var config = MediaFormat.createVideoFormat(AVC, w, h);
            for (String key : new String[] {"csd-0", "csd-1", "csd-2"}) {
                if (track.containsKey(key)) {
                    var csd = track.getByteBuffer(key);
                    if (csd != null) config.setByteBuffer(key, csd.duplicate());
                }
            }
            for (String key : new String[] {MediaFormat.KEY_COLOR_RANGE, MediaFormat.KEY_COLOR_STANDARD, MediaFormat.KEY_COLOR_TRANSFER}) {
                if (track.containsKey(key)) config.setInteger(key, track.getInteger(key));
            }
            config.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            codec = codecName == null ? MediaCodec.createDecoderByType(AVC) : MediaCodec.createByCodecName(codecName);
            codec.configure(config, null, null, 0);
            codec.start();

            long deadline = SystemClock.elapsedRealtime() + TIMEOUT_MS;
            var info = new MediaCodec.BufferInfo();
            boolean fed = false, signalEos = false;
            while (SystemClock.elapsedRealtime() < deadline) {
                if (!signalEos) {
                    int i = codec.dequeueInputBuffer(10_000);
                    if (i >= 0) {
                        if (!fed) {
                            var input = codec.getInputBuffer(i);
                            if (input == null || sample.remaining() > input.capacity()) return Proof.UNAVAILABLE;
                            input.clear();
                            input.put(sample.duplicate());
                            codec.queueInputBuffer(i, 0, sample.remaining(), 0, 0);
                            fed = true;
                        } else {
                            codec.queueInputBuffer(i, 0, 0, 1L, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            signalEos = true;
                        }
                    }
                }
                int found = codec.dequeueOutputBuffer(info, 10_000);
                if (found < 0) continue;
                try {
                    if (info.size > 0 && info.presentationTimeUs == 0) {
                        try (Image image = codec.getOutputImage(found)) {
                            if (image != null) return inspect(image, range(track, codec.getOutputFormat(found)), w, h);
                        }
                    }
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) return Proof.UNAVAILABLE;
                } finally { codec.releaseOutputBuffer(found, false); }
            }
        } catch (IOException | RuntimeException ignored) {
            // A missing flexible-output decoder is not evidence of black.
        } finally {
            if (codec != null) try { codec.release(); } catch (RuntimeException ignored) {}
        }
        return Proof.UNAVAILABLE;
    }

    private static BlackPixels.Range range(MediaFormat encoded, MediaFormat decoded) {
        String key = MediaFormat.KEY_COLOR_RANGE;
        int e = encoded.containsKey(key) ? encoded.getInteger(key) : 0;
        int d = decoded.containsKey(key) ? decoded.getInteger(key) : 0;
        if (e == MediaFormat.COLOR_RANGE_FULL || d == MediaFormat.COLOR_RANGE_FULL) return BlackPixels.Range.FULL;
        if (e == MediaFormat.COLOR_RANGE_LIMITED && (d == MediaFormat.COLOR_RANGE_LIMITED || d == 0)) {
            return BlackPixels.Range.LIMITED;
        }
        return BlackPixels.Range.UNSPECIFIED;
    }

    private static Proof inspect(Image image, BlackPixels.Range range, int width, int height) {
        if (image.getFormat() != ImageFormat.YUV_420_888) return Proof.UNAVAILABLE;
        var crop = image.getCropRect();
        var planes = image.getPlanes();
        if (crop.width() != width || crop.height() != height || planes.length != 3) return Proof.UNAVAILABLE;
        return BlackPixels.isBlack(range, plane(planes[0]), plane(planes[1]), plane(planes[2]),
                crop.left, crop.top, crop.right, crop.bottom) ? Proof.BLACK : Proof.NOT_BLACK;
    }

    private static BlackPixels.Plane plane(Image.Plane plane) {
        return new BlackPixels.Plane(plane.getBuffer(), plane.getRowStride(), plane.getPixelStride());
    }
}
