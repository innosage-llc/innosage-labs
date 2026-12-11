package co.innosage.recorderinterview;

import java.nio.ByteBuffer;
import java.util.Arrays;

public final class BlackPixelsTest {
    public static void main(String[] args) {
        var y = plane(6, 8, 1, 16);
        var plane = plane(3, 8, 2, 128);
        require(BlackPixels.isBlack(BlackPixels.Range.LIMITED, y, plane, plane, 0, 0, 6, 4), "video-range black");
        require(!BlackPixels.isBlack(BlackPixels.Range.FULL, y, plane, plane, 0, 0, 6, 4), "same pixels in full range are visible gray");
        require(!BlackPixels.isBlack(BlackPixels.Range.UNSPECIFIED, y, plane, plane, 0, 0, 6, 4), "unknown signaling cannot justify Y=16");
        var full = plane(6, 8, 1, 0);
        require(BlackPixels.isBlack(BlackPixels.Range.FULL, full, plane, plane, 1, 1, 5, 4), "cropped full-range black with padded rows");
        require(BlackPixels.isBlack(BlackPixels.Range.UNSPECIFIED, full, plane, plane, 0, 0, 6, 4), "Y=0 is zero under either SDR range");
        y.bytes.put(3 * 8 + 5, (byte)17);
        require(!BlackPixels.isBlack(BlackPixels.Range.LIMITED, y, plane, plane, 0, 0, 6, 4), "a last-pixel luma leak is rejected");
        y.bytes.put(3 * 8 + 5, (byte)15);
        require(!BlackPixels.isBlack(BlackPixels.Range.LIMITED, y, plane, plane, 0, 0, 6, 4), "subblack variation is still nonuniform data");
        require(BlackPixels.isBlack(BlackPixels.Range.LIMITED, y, plane, plane, 1, 1, 5, 4), "padding outside visible crop does not alter proof");
        plane.bytes.put(8 + 4, (byte)127);
        require(!BlackPixels.isBlack(BlackPixels.Range.LIMITED, y, plane, plane, 0, 0, 5, 4), "one chroma outlier cannot prove black");
        var cut = new BlackPixels.Plane(ByteBuffer.allocate(2), 8, 2);
        require(!BlackPixels.isBlack(BlackPixels.Range.LIMITED, y, cut, plane, 1, 1, 5, 4), "truncated planes fail closed");
        System.out.println("BlackPixelsTest passed");
    }

    private static BlackPixels.Plane plane(int width, int stride, int step, int value) {
        byte[] bytes = new byte[stride * 5];
        Arrays.fill(bytes, (byte)127); // deliberate nonblack row padding
        for (int y = 0; y < 4; y++) for (int x = 0; x < width; x++) bytes[y * stride + x * step] = (byte)value;
        return new BlackPixels.Plane(ByteBuffer.wrap(bytes), stride, step);
    }

    private static void require(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}
