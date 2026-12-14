package co.innosage.recorderinterview;
import java.nio.ByteBuffer;
public final class PortableRulesTest {
    static ByteBuffer avc(int p,int f,int l){return ByteBuffer.wrap(new byte[]{0,0,0,1,0x67,(byte)p,(byte)f,(byte)l});}
    static void check(boolean b){if(!b)throw new AssertionError();}
    // Android's MP4 writer can smooth a <100 µs change in sample duration.
    // A six-tick correction on its 90 kHz video clock broke a real 9.671 s cut.
    private static long ticks(long ptsUs) { return (ptsUs * 90_000L + 500_000L) / 1_000_000L; }
    private static long muxedBoundary(long a, long b, long cut) {
        long previous = ticks(b) - ticks(a);
        long current = ticks(cut) - ticks(b);
        return (ticks(b) + (Math.abs(current - previous) < 9 ? previous : current)) * 1000 / 90;
    }
    private static void checkPrivacyClock() {
        long cut = 9_671_000L;
        check(muxedBoundary(9_604_133, 9_637_600, cut) == cut + 66);
        check(muxedBoundary(PortableRules.videoTimestampUs(9_604_133),
                PortableRules.videoTimestampUs(9_637_600), PortableRules.videoTimestampUs(cut)) == cut);
        // A last pre-pause frame and a freshly resumed one cannot occupy the
        // same clock instant as the one black sample in a one-millisecond gap.
        check(PortableRules.videoTimestampUs(cut - 1) < cut);
        check(PortableRules.videoTimestampUs(cut) == cut);
        check(PortableRules.videoTimestampUs(cut + 1_001) >= cut + 1_000);
        check(PortableRules.videoTimestampUs(cut - 1) == PortableRules.videoTimestampUs(cut - 999));
        check(PortableRules.videoTimestampUs(22_745_999) < 22_746_000);
        check(PortableRules.videoTimestampUs(22_746_001) == 22_746_000);
        for (long length : new long[] {1, 34, 35, 251, 13_075, 300_000}) {
            long last = -1, count = 0;
            for (long t = 0; t < length * 1000; t = ++count * 1_000_000L / 30) {
                long pts = PortableRules.videoTimestampUs(cut + t);
                check(pts > last && pts >= cut && pts < cut + length * 1000);
                check(pts % 1000 == 0 && cut + t - pts >= 0 && cut + t - pts < 1000);
                last = pts;
            }
            check(count == (length * 1000 - 1) * 30 / 1_000_000 + 1);
        }
    }
    public static void main(String[] args){
        checkPrivacyClock();
        check(PortableRules.constrainedBaseline(avc(66,0xc0,31)));
        check(!PortableRules.constrainedBaseline(avc(100,0,31)));
        check(!PortableRules.constrainedBaseline(avc(66,0x80,31)));
        check(!PortableRules.constrainedBaseline(avc(66,0xc0,40)));
        check(!PortableRules.constrainedBaseline(ByteBuffer.wrap(new byte[]{0,0,1,0x67})));
        check(PortableRules.aacLc(ByteBuffer.wrap(new byte[]{0x11,(byte)0x88})));
        check(!PortableRules.aacLc(ByteBuffer.wrap(new byte[]{0x28,0})));
        check(PortableRules.activeSlot(1_000_000,1000)==0);
        check(PortableRules.activeSlot(1_014_000,1000)==0);
        check(PortableRules.activeSlot(1_033_333,1000)==1);
        System.out.println("PortableRulesTest passed");
    }
}
