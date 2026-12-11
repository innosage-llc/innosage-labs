package co.innosage.recorderinterview;

import android.graphics.ImageFormat;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.SystemClock;
import java.io.File;
import java.io.IOException;
import java.util.List;

/** Verify the actual final file before publishing it. Seek from the nearest sync point,
 * drain sequentially through each privacy window, and check every displayed YUV picture. */
final class BlackoutVerifier {
    static final class NonUniform extends IOException {
        NonUniform() { super("Nonblack encoded privacy interval"); }
    }
    static void check(File file,List<SessionTimeline.Part> timeline)throws IOException {
        var input=new MediaExtractor();
        try {
            input.setDataSource(file.getAbsolutePath());
            int vi=-1;
            for(int i=0;i<input.getTrackCount();i++)if("video/avc".equals(input.getTrackFormat(i).getString(MediaFormat.KEY_MIME)))vi=i;
            if(vi<0)throw new IOException("Missing AVC");
            input.selectTrack(vi);
            for(var part:timeline)if(part.black())span(input,input.getTrackFormat(vi),part.startMs*1000L,part.endMs*1000L);
        } finally {input.release();}
    }
    private static void span(MediaExtractor input,MediaFormat f,long from,long end)throws IOException{
        // Some indexed seeks round up by a single MP4 timebase tick. Seeking at the
        // start itself (and decoding any preceding keyframe) avoids that dependency.
        input.seekTo(from,MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
        f.setInteger(MediaFormat.KEY_ROTATION,0);
        f.setInteger(MediaFormat.KEY_COLOR_FORMAT,MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
        var decoder=MediaCodec.createDecoderByType("video/avc");
        int count=0;
        try{
            decoder.configure(f,null,null,0);decoder.start();
            boolean eos=false;var info=new MediaCodec.BufferInfo();long last=SystemClock.elapsedRealtime(),prev=Long.MIN_VALUE;
            while(true){
                if(!eos){int i=decoder.dequeueInputBuffer(0);
                    if(i>=0){long t=input.getSampleTime();
                        if(t<0||t>=end){decoder.queueInputBuffer(i,0,0,0,MediaCodec.BUFFER_FLAG_END_OF_STREAM);eos=true;}
                        else{int n=input.readSampleData(decoder.getInputBuffer(i),0);decoder.queueInputBuffer(i,0,n,t,0);input.advance();}
                        last=SystemClock.elapsedRealtime();}}
                int k=decoder.dequeueOutputBuffer(info,6000);
                if(k>=0){
                    try{
                        long t=info.presentationTimeUs;
                        if(info.size>0&&t>=from-12&&t<end){
                            if(count==0&&Math.abs(t-from)>12 || count>0&&t<=prev)throw new IOException("Missing blackout boundary");
                            try(Image im=decoder.getOutputImage(k)){
                                if(im==null||im.getFormat()!=ImageFormat.YUV_420_888)throw new IOException("Blackout image unavailable");
                                var r=im.getCropRect();var p=im.getPlanes();
                                var df=decoder.getOutputFormat(k);
                                boolean full=PortableAvc.integer(df,MediaFormat.KEY_COLOR_RANGE,0)==MediaFormat.COLOR_RANGE_FULL;
                                if(!BlackPixels.isBlack(full?BlackPixels.Range.FULL:BlackPixels.Range.LIMITED,plane(p[0]),plane(p[1]),plane(p[2]),
                                        r.left,r.top,r.right,r.bottom)){
                                    throw new NonUniform();}
                            }
                            prev=t;count++;
                        }
                        if((info.flags&MediaCodec.BUFFER_FLAG_END_OF_STREAM)!=0)break;
                    }finally{decoder.releaseOutputBuffer(k,false);}last=SystemClock.elapsedRealtime();
                }
                if(SystemClock.elapsedRealtime()-last>15_000L)throw new IOException("Blackout decoder timed out");
            }
        }finally{decoder.release();}
        long expected=(end-from-1)*30/1_000_000L+1;
        if(count!=expected)throw new IOException("Incorrect blackout sample count");
    }
    private static BlackPixels.Plane plane(Image.Plane p){return new BlackPixels.Plane(p.getBuffer(),p.getRowStride(),p.getPixelStride());}
}
