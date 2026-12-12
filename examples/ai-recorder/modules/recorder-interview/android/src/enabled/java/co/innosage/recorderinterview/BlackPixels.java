package co.innosage.recorderinterview;

import java.nio.ByteBuffer;

/** Proof on visible 8-bit 4:2:0 planes, before any device RGB preview/thumbnail conversion. */
final class BlackPixels {
    enum Range { FULL, LIMITED, UNSPECIFIED }

    static final class Plane {
        final ByteBuffer bytes;
        final int row, step;

        Plane(ByteBuffer bytes, int row, int step) {
            this.bytes = bytes.slice();
            this.row = row;
            this.step = step;
        }

        int at(int x, int y) {
            long index = (long) y * row + (long) x * step;
            return row > 0 && step > 0 && index >= 0 && index < bytes.limit() ? bytes.get((int) index) & 255 : -1;
        }

        boolean uniform(int left, int top, int right, int bottom, int value) {
            if (value < 0 || left < 0 || top < 0 || left >= right || top >= bottom ||
                    at(right - 1, bottom - 1) < 0 || (long) (right - 1) * step >= row) return false;
            // One bounded bulk read per row avoids a native direct-buffer call per pixel.
            int span=(right-left-1)*step+1;
            byte[] scan=new byte[span];
            ByteBuffer src=bytes.duplicate();
            for (int y = top; y < bottom; y++) {
                src.position(y*row+left*step);
                src.get(scan,0,span);
                for (int x=0;x<span;x+=step) {
                    if ((scan[x] & 255) != value) return false;
                }
            }
            return true;
        }
    }

    static boolean isBlack(Range range, Plane y, Plane u, Plane v, int left, int top, int right, int bottom) {
        if (left < 0 || top < 0 || left >= right || top >= bottom) return false;
        // Limited-range luma at/below 16 maps to exactly zero on SDR output. Require
        // one uniform value, not a tolerance that could admit dark retained imagery.
        int luminance = y.at(left, top);
        if (luminance < 0 || luminance > (range == Range.LIMITED ? 16 : 0) ||
                !y.uniform(left, top, right, bottom, luminance)) return false;
        int cl = left / 2, ct = top / 2, cr = (right + 1) / 2, cb = (bottom + 1) / 2;
        return u.uniform(cl, ct, cr, cb, 128) && v.uniform(cl, ct, cr, cb, 128);
    }
}
