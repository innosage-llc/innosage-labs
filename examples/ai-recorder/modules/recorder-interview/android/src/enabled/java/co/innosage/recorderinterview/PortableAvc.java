package co.innosage.recorderinterview;

import android.graphics.ImageFormat;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.os.SystemClock;
import android.util.Log;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.List;

/**
 * One continuous, ordinary AVC encode. Camera and generated blackout pictures enter the
 * same encoder in display order. Nothing is spliced; there is no seed, IDR lookup,
 * cross-encoder SPS assumption, thumbnail check, or dependency on all-keyframe AVC.
 * Media3 has already fit/rotated the camera segments; AAC is copied, never re-encoded.
 */
final class PortableAvc {
    private static final String AVC="video/avc", AAC="audio/mp4a-latm";
    private static final int BASE=MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline;
    private static final int CBASE=MediaCodecInfo.CodecProfileLevel.AVCProfileConstrainedBaseline;
    private static final int LEVEL=MediaCodecInfo.CodecProfileLevel.AVCLevel31;
    private static final int FLEX=MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible;
    private static final long TIMEOUT_MS=20_000;
    private final MediaExtractor video=new MediaExtractor(), audio=new MediaExtractor();
    private final ByteBuffer aac=ByteBuffer.allocateDirect(65536);
    private final MediaCodec.BufferInfo encInfo=new MediaCodec.BufferInfo();
    private final List<SessionTimeline.Part> timeline;
    private final long endUs;
    private MediaCodec enc, dec;
    private MediaMuxer mux;
    private int outVideo=-1, outAudio=-1, width, height, partIndex;
    private final boolean intraOnly;
    private boolean muxStarted, encDone, fullInput;
    private long nextBlackIndex, lastPts=-1;
    private byte[][] rows, dark;
    private long frames, black, activeSlot=-1;
    private PortableAvc(List<SessionTimeline.Part> t,long end,boolean intra){timeline=t;endUs=end;intraOnly=intra;}
    static void write(File source,File destination,List<SessionTimeline.Part> t,long endUs,boolean intraOnly)throws IOException {
        var path=new PortableAvc(t,endUs,intraOnly);
        try {path.process(source,destination);}
        finally {
            if(path.dec!=null)path.dec.release();
            if(path.enc!=null)path.enc.release();
            path.video.release();path.audio.release();
            if(path.mux!=null)path.mux.release();
        }
    }
    // MediaFormat.getInteger(key, default) was only introduced in API 29.
    static int integer(MediaFormat format,String key,int fallback){
        return format.containsKey(key)?format.getInteger(key):fallback;
    }
    private static int track(MediaExtractor e,String mime)throws IOException{
        for(int i=0;i<e.getTrackCount();i++)if(mime.equals(e.getTrackFormat(i).getString(MediaFormat.KEY_MIME)))return i;
        throw new IOException("Missing required track");
    }
    private void process(File in,File out)throws IOException{
        video.setDataSource(in.getAbsolutePath());audio.setDataSource(in.getAbsolutePath());
        int vi=track(video,AVC), ai=track(audio,AAC);video.selectTrack(vi);audio.selectTrack(ai);
        var vf=video.getTrackFormat(vi);var af=audio.getTrackFormat(ai);
        width=vf.getInteger(MediaFormat.KEY_WIDTH);height=vf.getInteger(MediaFormat.KEY_HEIGHT);
        if(width*height>1280*720||(width&1)!=0||(height&1)!=0)throw new IOException("Unsupported export dimensions");
        int rotation=PortableAvc.integer(vf,MediaFormat.KEY_ROTATION,0);
        // Do not apply metadata rotation to raw decoder output; attach it once to the final MP4.
        vf.setInteger(MediaFormat.KEY_ROTATION,0);vf.setInteger(MediaFormat.KEY_COLOR_FORMAT,FLEX);
        fullInput=PortableAvc.integer(vf,MediaFormat.KEY_COLOR_RANGE,MediaFormat.COLOR_RANGE_LIMITED)==MediaFormat.COLOR_RANGE_FULL;
        var target=MediaFormat.createVideoFormat(AVC,width,height);
        target.setInteger(MediaFormat.KEY_COLOR_FORMAT,FLEX);target.setInteger(MediaFormat.KEY_BIT_RATE,5_000_000);
        target.setInteger(MediaFormat.KEY_FRAME_RATE,30);target.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL,intraOnly?0:1);
        target.setInteger(MediaFormat.KEY_PROFILE,CBASE);target.setInteger(MediaFormat.KEY_LEVEL,LEVEL);
        target.setInteger(MediaFormat.KEY_MAX_B_FRAMES,0);target.setInteger(MediaFormat.KEY_COLOR_RANGE,MediaFormat.COLOR_RANGE_LIMITED);
        target.setInteger(MediaFormat.KEY_COLOR_STANDARD,PortableAvc.integer(vf,MediaFormat.KEY_COLOR_STANDARD,MediaFormat.COLOR_STANDARD_BT709));
        target.setInteger(MediaFormat.KEY_COLOR_TRANSFER,MediaFormat.COLOR_TRANSFER_SDR_VIDEO);
        rows=new byte[][]{new byte[width],new byte[width/2],new byte[width/2]};
        dark=new byte[][]{new byte[width],new byte[width/2],new byte[width/2]};
        // Give the 8-bit limited-range decoder headroom below legal black. An OEM
        // encoder can turn input 16 into 17 at the edge of a privacy transition.
        // We still require a spatially uniform decoded frame (never a dark-picture threshold).
        for(int i=0;i<3;i++)Arrays.fill(dark[i],(byte)(i==0?0:128));
        enc=startEncoder(target); dec=MediaCodec.createDecoderByType(AVC);
        dec.configure(vf,null,null,0);dec.start();
        mux=new MediaMuxer(out.getAbsolutePath(),MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        mux.setOrientationHint(((rotation%360)+360)%360);outAudio=mux.addTrack(af);
        var info=new MediaCodec.BufferInfo();boolean queuedEnd=false,decodeDone=false;
        long progress=SystemClock.elapsedRealtime();
        while(!decodeDone){
            if(Thread.currentThread().isInterrupted())throw new IOException("Export interrupted");
            if(!queuedEnd){
                int input=dec.dequeueInputBuffer(0);
                if(input>=0){
                    var b=dec.getInputBuffer(input);
                    int n=video.readSampleData(b,0);
                    if(n<0){dec.queueInputBuffer(input,0,0,0,MediaCodec.BUFFER_FLAG_END_OF_STREAM);queuedEnd=true;}
                    else{dec.queueInputBuffer(input,0,n,video.getSampleTime(),0);video.advance();}
                    progress=SystemClock.elapsedRealtime();
                }
            }
            int index=dec.dequeueOutputBuffer(info,5000);
            if(index==MediaCodec.INFO_OUTPUT_FORMAT_CHANGED){
                var actual=dec.getOutputFormat();
                if(actual.containsKey(MediaFormat.KEY_COLOR_RANGE))
                    fullInput=actual.getInteger(MediaFormat.KEY_COLOR_RANGE)==MediaFormat.COLOR_RANGE_FULL;
            } else if(index>=0){
                try{
                    long pts=info.presentationTimeUs;
                    if(info.size>0 && pts>=0 && pts<endUs && (info.flags&MediaCodec.BUFFER_FLAG_CODEC_CONFIG)==0){
                        blackThrough(pts);
                        long videoPts = PortableRules.videoTimestampUs(pts);
                        if(partIndex<timeline.size()&&!timeline.get(partIndex).black()&&videoPts>lastPts){
                            long slot=PortableRules.activeSlot(pts,timeline.get(partIndex).startMs);
                            if(slot>activeSlot){activeSlot=slot;
                            try(Image im=dec.getOutputImage(index)){
                                if(im==null||im.getFormat()!=ImageFormat.YUV_420_888)throw new IOException("No normalized decoder image");
                                frame(im,videoPts);
                            }}
                        }
                    }
                    decodeDone=(info.flags&MediaCodec.BUFFER_FLAG_END_OF_STREAM)!=0;
                }finally{dec.releaseOutputBuffer(index,false);}
                progress=SystemClock.elapsedRealtime();
            }
            drain(0);
            if(SystemClock.elapsedRealtime()-progress>TIMEOUT_MS)throw new IOException("Decoder timed out");
        }
        blackThrough(endUs);int input=input();enc.queueInputBuffer(input,0,0,endUs,MediaCodec.BUFFER_FLAG_END_OF_STREAM);
        long stop=SystemClock.elapsedRealtime()+TIMEOUT_MS;
        while(!encDone){drain(10000);if(SystemClock.elapsedRealtime()>stop)throw new IOException("Encoder EOS timed out");}
        if(!muxStarted||frames==0)throw new IOException("Empty AVC movie");
        audioThrough(endUs-1);
        var eos=new MediaCodec.BufferInfo();eos.set(0,0,endUs,MediaCodec.BUFFER_FLAG_END_OF_STREAM);
        mux.writeSampleData(outVideo,ByteBuffer.allocateDirect(0),eos);
        mux.stop();muxStarted=false;
        Log.i("RecorderInterview","portable_avc_v1 frames="+frames+" generated_black="+black+" seed=false");
    }
    private MediaCodec startEncoder(MediaFormat target)throws IOException{
        var codecs=new java.util.ArrayList<>(Arrays.asList(new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()));
        if(intraOnly&&android.os.Build.VERSION.SDK_INT>=29)
            codecs.sort(java.util.Comparator.comparing(c->!c.isSoftwareOnly()));
        for(var ci:codecs){
            if(!ci.isEncoder()||(android.os.Build.VERSION.SDK_INT>=29&&ci.isAlias()))continue;
            MediaCodec trial=null;
            try{
                var caps=ci.getCapabilitiesForType(AVC);
                boolean flex=Arrays.stream(caps.colorFormats).anyMatch(c->c==FLEX);
                boolean base=Arrays.stream(caps.profileLevels).anyMatch(p->p.profile==BASE||p.profile==CBASE);
                if(!flex||!base||!caps.getVideoCapabilities().areSizeAndRateSupported(width,height,30))continue;
                for(int requested:new int[]{CBASE,BASE}){
                    try{
                        target.setInteger(MediaFormat.KEY_PROFILE,requested);
                        trial=MediaCodec.createByCodecName(ci.getName());trial.configure(target,null,null,MediaCodec.CONFIGURE_FLAG_ENCODE);
                        trial.start();return trial;
                    }catch(IllegalArgumentException|IllegalStateException|IOException rejected){
                        if(trial!=null)trial.release();trial=null;
                    }
                }
            }catch(IllegalArgumentException|IllegalStateException rejected){if(trial!=null)trial.release();}
        }
        throw new IOException("No encoder accepted baseline 720p");
    }
    private void blackThrough(long limit)throws IOException{
        while(partIndex<timeline.size()){
            var part=timeline.get(partIndex);long from=part.startMs*1000L,to=part.endMs*1000L;
            if(from>limit)return;
            if(part.black()){
                long t;while((t=from+nextBlackIndex*1_000_000L/30)<to&&t<=limit){
                    long videoPts = PortableRules.videoTimestampUs(t);
                    if (videoPts <= lastPts) throw new IOException("Non-monotonic privacy sample");
                    frame(null,videoPts);
                    black++;
                    nextBlackIndex++;
                }
            }
            if(limit<to)return;
            partIndex++;nextBlackIndex=0;activeSlot=-1;
        }
    }
    private int input()throws IOException{
        long until=SystemClock.elapsedRealtime()+TIMEOUT_MS;
        while(true){drain(0);int i=enc.dequeueInputBuffer(5000);if(i>=0)return i;
            if(SystemClock.elapsedRealtime()>until)throw new IOException("AVC input timed out");}
    }
    private void frame(Image src,long pts)throws IOException{
        if(src==null && nextBlackIndex==0){
            android.os.Bundle request=new android.os.Bundle();
            request.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME,0);enc.setParameters(request);
        }
        int i=input();
        try(Image dest=enc.getInputImage(i)){
            if(dest==null||dest.getFormat()!=ImageFormat.YUV_420_888)throw new IOException("No encoder YUV input");
            var crop=src!=null?src.getCropRect():null;
            if(crop!=null&&(crop.width()!=width||crop.height()!=height))throw new IOException("Unexpected decoder crop");
            for(int p=0;p<3;p++){
                int half=p==0?1:2,w=width/half,h=height/half;
                var dp=dest.getPlanes()[p];var db=dp.getBuffer().duplicate();int db0=db.position();
                Image.Plane sp=src==null?null:src.getPlanes()[p];
                var sb=sp==null?null:sp.getBuffer().duplicate();int sb0=sb==null?0:sb.position();
                byte[] row=sp==null?dark[p]:rows[p];
                for(int y=0;y<h;y++){
                    if(sp!=null){
                        int base=sb0+(crop.top/half+y)*sp.getRowStride()+crop.left/half*sp.getPixelStride();
                        if(sp.getPixelStride()==1){sb.position(base);sb.get(row,0,w);}
                        else for(int x=0;x<w;x++)row[x]=sb.get(base+x*sp.getPixelStride());
                        if(fullInput)for(int x=0;x<w;x++)row[x]=(byte)(16+((row[x]&255)*(p==0?219:224)+127)/255);
                    }
                    int d=db0+y*dp.getRowStride();if(dp.getPixelStride()==1){db.position(d);db.put(row,0,w);}
                    else for(int x=0;x<w;x++)db.put(d+x*dp.getPixelStride(),row[x]);
                }
            }
        }
        enc.queueInputBuffer(i,0,width*height*3/2,pts,0);lastPts=pts;frames++;
        drain(0);
    }
    private void drain(long wait)throws IOException{
        while(true){
            int i=enc.dequeueOutputBuffer(encInfo,wait);wait=0;
            if(i==MediaCodec.INFO_TRY_AGAIN_LATER)return;
            if(i==MediaCodec.INFO_OUTPUT_FORMAT_CHANGED){
                if(muxStarted)throw new IOException("AVC format changed during take");
                var format=enc.getOutputFormat();
                if(!baselineSps(format))throw new IOException("AVC encoder did not emit Baseline <=3.1");
                outVideo=mux.addTrack(format);mux.start();muxStarted=true;
            }else if(i>=0){
                try{
                    if(encInfo.size>0&&(encInfo.flags&MediaCodec.BUFFER_FLAG_CODEC_CONFIG)==0){
                        if (encInfo.presentationTimeUs % 1000L != 0)
                            throw new IOException("Encoder changed the video clock");
                        audioThrough(encInfo.presentationTimeUs);mux.writeSampleData(outVideo,enc.getOutputBuffer(i),encInfo);
                    }
                    encDone|=(encInfo.flags&MediaCodec.BUFFER_FLAG_END_OF_STREAM)!=0;
                }finally{enc.releaseOutputBuffer(i,false);}
            }
        }
    }
    /** AVC profile_idc=66, <= level_idc 31; don't trust an encoder's requested settings. */
    static boolean baselineSps(MediaFormat format){
        return PortableRules.constrainedBaseline(format.getByteBuffer("csd-0"));
    }
    private void audioThrough(long pts)throws IOException{
        while(audio.getSampleTime()!=-1&&audio.getSampleTime()<=pts){
            if(audio.getSampleTime()>=0){aac.clear();int n=audio.readSampleData(aac,0);
                if(n<=0||n>aac.capacity())throw new IOException("Invalid AAC packet");
                var bi=new MediaCodec.BufferInfo();bi.set(0,n,audio.getSampleTime(),0);mux.writeSampleData(outAudio,aac,bi);}
            audio.advance();
        }
    }
}
