package co.innosage.recorderinterview;

import androidx.media3.common.Format;
import androidx.media3.common.Metadata;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.muxer.BufferInfo;
import androidx.media3.muxer.Muxer;
import androidx.media3.muxer.MuxerException;
import androidx.media3.transformer.InAppMp4Muxer;
import com.google.common.collect.ImmutableList;
import java.nio.ByteBuffer;

/**
 * Avoid a multi-packet leading AAC edit in recordings meant for Recorder's existing importer.
 * Forget only complete preroll units, proven by the next timestamp to end at/before movie zero.
 * Keep an AAC unit that straddles zero at its original timestamp. Never shift valid audio or video.
 */
@UnstableApi
final class RecorderCompatibleMuxer implements Muxer.Factory {
    private final InAppMp4Muxer.Factory factory;

    RecorderCompatibleMuxer(long durationUs) {
        factory = new InAppMp4Muxer.Factory().setVideoDurationUs(durationUs);
    }

    @Override public ImmutableList<String> getSupportedSampleMimeTypes(int type) {
        return factory.getSupportedSampleMimeTypes(type);
    }

    @Override public boolean supportsWritingNegativeTimestampsInEditList() { return true; }

    @Override public Muxer create(String path) throws MuxerException {
        return new PrerollGate(factory.create(path));
    }

    private static final class PrerollGate implements Muxer {
        private final Muxer result;
        private int aac = -1;
        private ByteBuffer heldAudio;
        private BufferInfo heldInfo;

        PrerollGate(Muxer result) { this.result = result; }

        @Override public int addTrack(Format format) throws MuxerException {
            int id = result.addTrack(format);
            if (MimeTypes.AUDIO_AAC.equals(format.sampleMimeType)) aac = id;
            return id;
        }

        @Override public void writeSampleData(int track, ByteBuffer bytes, BufferInfo sample) throws MuxerException {
            if (track != aac || sample.size == 0) {
                result.writeSampleData(track, bytes, sample);
                return;
            }
            if (heldInfo != null) {
                if (sample.presentationTimeUs > 0) result.writeSampleData(track, heldAudio, heldInfo);
                heldAudio = null;
                heldInfo = null;
            }
            if (sample.presentationTimeUs < 0) {
                ByteBuffer copy = bytes.duplicate();
                copy.limit(copy.position() + sample.size);
                heldAudio = ByteBuffer.allocateDirect(sample.size);
                heldAudio.put(copy).flip();
                heldInfo = sample;
            } else {
                result.writeSampleData(track, bytes, sample);
            }
        }

        @Override public void addMetadataEntry(Metadata.Entry entry) {
            result.addMetadataEntry(entry);
        }

        @Override public void close() throws MuxerException {
            try {
                if (heldInfo != null) result.writeSampleData(aac, heldAudio, heldInfo);
            } finally {
                heldAudio = null;
                heldInfo = null;
                result.close();
            }
        }
    }
}
