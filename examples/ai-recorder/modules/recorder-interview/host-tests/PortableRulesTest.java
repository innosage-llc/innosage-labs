package co.innosage.recorderinterview;
import java.nio.ByteBuffer;
public final class PortableRulesTest {
    static ByteBuffer avc(int p,int f,int l){return ByteBuffer.wrap(new byte[]{0,0,0,1,0x67,(byte)p,(byte)f,(byte)l});}
    static void check(boolean b){if(!b)throw new AssertionError();}
    public static void main(String[] args){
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
