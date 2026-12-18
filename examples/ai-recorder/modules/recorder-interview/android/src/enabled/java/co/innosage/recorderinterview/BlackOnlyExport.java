package co.innosage.recorderinterview;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.transformer.AudioEncoderSettings;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;

/** No camera was recorded. Encode the real WAV once; never create an hour of raw video.
 * The APK's generated closed GOP starts at an IDR (no prior references). Check each decoded
 * picture in the first output GOP, then verify the bytes and times of EVERY published picture. */
@UnstableApi
final class BlackOnlyExport {
    private static final int FPS = 30, PACKET_MAX = 16 * 1024;
    private static final long MIB = 1024L * 1024L;

    static Transformer start(Context context, File dir, File wav, long ms, boolean portrait, File result,
                             SessionExport.Outcome outcome) throws IOException {
        // Known scratch names retain the ordinary stopped-take journal/cleanup semantics.
        File aac = new File(dir, "composing.mp4"), candidate = new File(dir, "blackout-verified.mp4");
        if (result.exists() || (aac.exists() && !aac.delete()) || (candidate.exists() && !candidate.delete()))
            throw new IOException("Cannot start isolated MP4 export");
        check(ms > 0 && wav.length() == 44L + ms * 96L, "Incomplete PCM source");
        // Two simultaneous copies of 96kb/s AAC, plus ~3.1 kB/s video, indexes, and margin.
        if (dir.getUsableSpace() < 16*MIB + 40L*ms)
            throw new IOException("Insufficient private export storage");
        Handler main = new Handler(Looper.getMainLooper());
        var encoder = new DefaultEncoderFactory.Builder(context).setRequestedAudioEncoderSettings(
                new AudioEncoderSettings.Builder().setProfile(MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                        .setBitrate(96_000).build()).build();
        Transformer transformer = new Transformer.Builder(context).setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setEncoderFactory(encoder)
                .addListener(new Transformer.Listener() {
                    @Override public void onCompleted(Composition c, ExportResult r) {
                        new Thread(() -> {
                            String failure = null;
                            try {
                                Gop black = Gop.load(context);
                                mux(aac, candidate, ms * 1000L, portrait, black);
                                black.verify(candidate, ms * 1000L, portrait);
                                failure = SessionExport.verify(candidate, ms);
                                if (failure == null && (result.exists() || !candidate.renameTo(result)))
                                    failure = "Could not commit the local MP4.";
                            } catch (IOException | RuntimeException e) {
                                android.util.Log.w("RecorderInterview", "Black-only export failed: " + e.getClass().getSimpleName()
                                        + (e instanceof InvalidMovie ? ": " + e.getMessage() : ""));
                                failure = "Could not finish the local MP4 (AR-MP4-BLACK). Your take is retained.";
                            } finally {
                                aac.delete();
                                candidate.delete();
                            }
                            final String error = failure;
                            main.post(() -> outcome.complete(error == null ? result : null, error));
                        }, "recorder-black-only-export").start();
                    }
                    @Override public void onError(Composition c, ExportResult r, ExportException e) {
                        aac.delete();
                        outcome.complete(null, "Could not encode the local audio. Your take is retained.");
                    }
                }).build();
        // Give AAC priming/drain room beyond the take. This is a scratch-only tail:
        // the final mux never accepts a sample starting at/after the stop timestamp.
        var track = new EditedMediaItemSequence.Builder(java.util.Collections.singleton(C.TRACK_TYPE_AUDIO))
                .addItem(new EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(wav))).build())
                .addGap(150_000L).build();
        transformer.start(new Composition.Builder(track).build(), aac.getAbsolutePath());
        return transformer;
    }

    private static final class InvalidMovie extends IOException {
        InvalidMovie(String s) { super(s); }
    }
    private static void check(boolean ok, String message) throws IOException {
        if (!ok) throw new InvalidMovie(message);
    }
    private static long frameUs(long index) {
        return PortableRules.videoTimestampUs(index * 1_000_000L / FPS);
    }
    private static long frameCount(long us) {
        return (us * FPS + 999_999L) / 1_000_000L;
    }

    private static final class Gop {
        final MediaFormat format;
        final ByteBuffer[] frames = new ByteBuffer[FPS];
        Gop(MediaFormat f) { format=f; }

        static Gop load(Context context) throws IOException {
            var input = new MediaExtractor();
            try (AssetFileDescriptor asset = context.getResources().openRawResourceFd(R.raw.interview_generated_black)) {
                input.setDataSource(asset.getFileDescriptor(), asset.getStartOffset(), asset.getLength());
                check(input.getTrackCount() == 1, "Unexpected black asset");
                var format = input.getTrackFormat(0);
                check(PortableAvc.baselineSps(format) && format.getInteger(MediaFormat.KEY_WIDTH) == 1280
                        && format.getInteger(MediaFormat.KEY_HEIGHT) == 720, "Invalid black format");
                input.selectTrack(0);
                Gop g = new Gop(format);
                for (int i=0;i<FPS;i++) {
                    long n = input.getSampleSize();
                    check(n > 0 && n <= PACKET_MAX && Math.abs(input.getSampleTime() - i*1_000_000L/FPS) <= 12
                            && input.getSampleFlags() == (i == 0 ? MediaExtractor.SAMPLE_FLAG_SYNC : 0),
                            "Unexpected black packet");
                    // Some extractors report the AVC sample length with 4-byte length prefixes
                    // and return 4-byte Annex B start codes when reading those samples.
                    var b = ByteBuffer.allocateDirect((int)n);
                    check(input.readSampleData(b,0)==n, "Truncated black packet");
                    b.position(0).limit((int)n);
                    g.frames[i] = b.asReadOnlyBuffer();
                    input.advance();
                }
                check(input.getSampleTime()<0, "Black GOP longer than expected");
                return g;
            } finally { input.release(); }
        }

        void verify(File file,long endUs,boolean portrait) throws IOException {
            var in = new MediaExtractor();
            try {
                in.setDataSource(file.getAbsolutePath());
                int vi=track(in, "video/avc");
                var f=in.getTrackFormat(vi);
                check(f.getInteger(MediaFormat.KEY_WIDTH)==1280 && f.getInteger(MediaFormat.KEY_HEIGHT)==720
                        && PortableAvc.integer(f,MediaFormat.KEY_ROTATION,0)==(portrait?90:0), "Invalid geometry");
                for(String key:new String[]{"csd-0","csd-1"})
                    check(f.containsKey(key) && format.getByteBuffer(key).duplicate().equals(f.getByteBuffer(key).duplicate()),
                            "Changed AVC parameter set");
                in.selectTrack(vi);
                // Prove every distinct picture in the actual candidate, with its final range,
                // SPS/PPS, and geometry. Later groups restart at the identical IDR.
                BlackoutVerifier.span(in, f, 0, Math.min(endUs, 1_000_000L));
                in.seekTo(0, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
                long count=frameCount(endUs);
                var b=ByteBuffer.allocateDirect(PACKET_MAX);
                for(long i=0;i<count;i++){
                    int pos=(int)(i%FPS);
                    ByteBuffer expected=frames[pos];
                    check(in.getSampleFlags()==(pos==0?MediaExtractor.SAMPLE_FLAG_SYNC:0)
                            && Math.abs(in.getSampleTime()-frameUs(i))<=12
                            && in.getSampleSize()==expected.remaining(), "Invalid final black timing or size");
                    b.clear();
                    int n=in.readSampleData(b,0);
                    check(n==expected.remaining(), "Truncated final black picture");
                    b.position(0).limit(n);
                    check(b.equals(expected), "Final black picture differs");
                    in.advance();
                }
                check(in.getSampleTime()<0, "Unexpected final picture");
            } finally { in.release(); }
        }
    }

    private static int track(MediaExtractor input,String mime) throws IOException {
        for(int i=0;i<input.getTrackCount();i++)
            if(mime.equals(input.getTrackFormat(i).getString(MediaFormat.KEY_MIME)))return i;
        throw new InvalidMovie("Required media track missing");
    }

    private static void mux(File aac,File target,long endUs,boolean portrait,Gop black) throws IOException {
        var audio=new MediaExtractor();
        MediaMuxer mux=null;
        try {
            audio.setDataSource(aac.getAbsolutePath());
            int ai=track(audio,"audio/mp4a-latm");
            audio.selectTrack(ai);
            mux=new MediaMuxer(target.getAbsolutePath(),MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            mux.setOrientationHint(portrait?90:0);
            int video=mux.addTrack(black.format), sound=mux.addTrack(audio.getTrackFormat(ai));
            mux.start();
            long count=frameCount(endUs), index=0, prevAudio=-1;
            // MediaExtractor exposes negative, encoder-priming AAC packets before timeline zero.
            // Skip them exactly as the mixed-camera exporter does; do not shift valid positive PTS.
            while(audio.getSampleTrackIndex()>=0 && audio.getSampleTime()<0) audio.advance();
            var packet=ByteBuffer.allocateDirect(65536);
            var info=new MediaCodec.BufferInfo();
            while(index<count || (audio.getSampleTime()>=0 && audio.getSampleTime()<endUs)){
                long t=audio.getSampleTime();
                if(t>=0 && t<endUs && (index==count || t<=frameUs(index))){
                    check(t>prevAudio && t-prevAudio<45_000L && audio.getSampleSize()<=packet.capacity(),
                            "Discontinuous AAC input");
                    packet.clear();
                    int n=audio.readSampleData(packet,0);
                    check(n>0, "Invalid AAC packet");
                    info.set(0,n,t,0);
                    mux.writeSampleData(sound,packet,info);
                    prevAudio=t; audio.advance();
                }else{
                    int slot=(int)(index % FPS);
                    ByteBuffer bytes=black.frames[slot].duplicate();
                    info.set(0,bytes.remaining(),frameUs(index++),slot==0?MediaCodec.BUFFER_FLAG_KEY_FRAME:0);
                    mux.writeSampleData(video,bytes,info);
                }
            }
            check(prevAudio>=0 && endUs-prevAudio <= 50_000L,"AAC tail gap " + (endUs - prevAudio));
            info.set(0,0,endUs,MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            mux.writeSampleData(video,ByteBuffer.allocateDirect(0),info);
            mux.stop();
        } finally { audio.release(); if(mux!=null)mux.release(); }
    }
}
