package co.innosage.recorderprobe;

import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.os.SystemClock;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayDeque;
import java.util.Arrays;

/** One picker-owned AAC-LC session. No video, source path or untrimmed PCM is written. */
final class EditedAudio implements AutoCloseable {
  private static final int BLOCK = 1024;
  private static final String AAC = MediaFormat.MIMETYPE_AUDIO_AAC;
  private final int rate, channels, stride;
  private final byte[] pcm;
  private final ArrayDeque<Range> pending = new ArrayDeque<>();
  private final MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
  private final File file;
  private MediaCodec decoder, encoder;
  private MediaMuxer muxer;
  private int track = -1, used;
  private long inputFrames, submittedFrames, outputBlocks;
  private boolean decoded, encoded;
  private volatile boolean cancelled;
  long firstUs;
  long frames;

  private static final class Range {
    final long timeUs, silence;
    final int skip, count;
    Range(long timeUs, int skip, int count, long silence) {
      this.timeUs = timeUs;
      this.skip = skip;
      this.count = count;
      this.silence = silence;
    }
  }

  // Encoder timestamps may start at 0 even if the payload contains priming.
  // Measure the selected codec's delay in a separate, memory-only session.
  // Neither the probe nor any of its packets enter the actual file.
  private static final class Marker {
    final ArrayDeque<byte[]> encoded = new ArrayDeque<>();
    byte[] config;
    long peakFrame;
    int peak;
  }
  private final Marker marker;

  private EditedAudio(int rate, int channels, File file) {
    check(rate > 0 && (channels == 1 || channels == 2));
    this.file = file;
    this.rate = rate;
    this.channels = channels;
    stride = channels * 2;
    pcm = new byte[BLOCK * stride];
    marker = file == null ? new Marker() : null;
  }

  EditedAudio(File target, int rate, int channels, byte[] config) throws IOException {
    this(rate, channels, target);
    check(target.isFile() && target.length() == 0);
    try {
      String name;
      try (EditedAudio probe = new EditedAudio(rate, channels, null)) {
        probe.startEncoder(null);
        name = probe.encoder.getName();
        firstUs = -timeUs(probe.measureDelay());
      }
      startEncoder(name);
      muxer = new MediaMuxer(file.getPath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
      startDecoder(config);
    } catch (IOException | RuntimeException failure) {
      close();
      throw failure;
    }
  }

  private void startDecoder(byte[] config) throws IOException {
    MediaFormat input = MediaFormat.createAudioFormat(AAC, rate, channels);
    input.setByteBuffer("csd-0", ByteBuffer.wrap(config));
    input.setInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT);
    decoder = MediaCodec.createDecoderByType(AAC);
    decoder.configure(input, null, null, 0);
    decoder.start();
  }

  private void startEncoder(String name) throws IOException {
    MediaFormat output = MediaFormat.createAudioFormat(AAC, rate, channels);
    output.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
    output.setInteger(MediaFormat.KEY_BIT_RATE, Math.min(rate * 4 * channels, channels == 1 ? 96000 : 160000));
    encoder = name == null ? MediaCodec.createEncoderByType(AAC) : MediaCodec.createByCodecName(name);
    encoder.configure(output, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
    encoder.start();
  }

  private long measureDelay() throws IOException {
    int impulse = BLOCK * 2 + 128;
    ByteBuffer signal = ByteBuffer.allocate(8 * BLOCK * stride).order(ByteOrder.nativeOrder());
    for (int n = 0; n < channels; n++) signal.putShort(impulse * stride + n * 2, (short)24000);
    feed(signal, BLOCK * 8);
    end(false);
    check(marker.config != null && !marker.encoded.isEmpty());
    startDecoder(marker.config);
    frames = 0;
    while (!marker.encoded.isEmpty()) {
      byte[] packet = marker.encoded.remove();
      append(ByteBuffer.allocate(12 + packet.length).putInt(packet.length).putShort((short)0)
          .putShort((short)BLOCK).putInt(0).put(packet).array());
    }
    end(true);
    check(pending.isEmpty() && marker.peak > 512 && marker.peakFrame >= impulse);
    return marker.peakFrame - impulse;
  }

  static void check(boolean ok) {
    if (!ok) throw new IllegalStateException("Invalid AAC edit or codec output.");
  }

  private long timeUs(long n) {
    return n / rate * 1000000L + n % rate * 1000000L / rate;
  }

  void append(byte[] bytes) {
    ByteBuffer data = ByteBuffer.wrap(bytes);
    while (data.hasRemaining()) {
      int size = data.getInt();
      int skip = data.getShort() & 65535;
      int count = data.getShort() & 65535;
      long silence = data.getInt() & 0xffffffffL;
      check(size > 0 && size <= 768 * channels && size <= data.remaining() && skip + count <= BLOCK);
      long time = timeUs(inputFrames);
      int index = inputIndex(true);
      ByteBuffer input = decoder.getInputBuffer(index);
      input.clear();
      input.put(bytes, data.position(), size);
      data.position(data.position() + size);
      pending.add(new Range(time, skip, count, silence));
      decoder.queueInputBuffer(index, 0, size, time, 0);
      inputFrames += BLOCK;
      while (drain(true, 0)) { /* drain immediately available samples */ }
    }
  }

  private int inputIndex(boolean decode) {
    MediaCodec codec = decode ? decoder : encoder;
    long deadline = SystemClock.elapsedRealtime() + 10000;
    while (true) {
      check(!cancelled && SystemClock.elapsedRealtime() < deadline);
      int index = codec.dequeueInputBuffer(0);
      if (index >= 0) return index;
      if (drain(decode, 2000)) deadline = SystemClock.elapsedRealtime() + 10000;
    }
  }

  private void end(boolean decode) {
    MediaCodec codec = decode ? decoder : encoder;
    int index = inputIndex(decode);
    codec.queueInputBuffer(index, 0, 0, timeUs(decode ? inputFrames : submittedFrames),
        MediaCodec.BUFFER_FLAG_END_OF_STREAM);
    long deadline = SystemClock.elapsedRealtime() + 10000;
    while (!(decode ? decoded : encoded)) {
      check(SystemClock.elapsedRealtime() < deadline);
      if (drain(decode, 10000)) deadline = SystemClock.elapsedRealtime() + 10000;
    }
  }

  private boolean drain(boolean decode, long timeoutUs) {
    check(!cancelled);
    MediaCodec codec = decode ? decoder : encoder;
    int index = codec.dequeueOutputBuffer(info, timeoutUs);
    if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
      MediaFormat format = codec.getOutputFormat();
      check(format.getInteger(MediaFormat.KEY_SAMPLE_RATE) == rate &&
          format.getInteger(MediaFormat.KEY_CHANNEL_COUNT) == channels);
      if (decode) {
        if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
          check(format.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_16BIT);
        }
      } else if (marker != null) {
        ByteBuffer config = format.getByteBuffer("csd-0");
        marker.config = new byte[config.remaining()];
        config.get(marker.config);
      } else {
        check(track == -1);
        track = muxer.addTrack(format);
        muxer.start();
      }
      return true;
    }
    if (index < 0) return false;
    // Feeding selected PCM may recursively drain the encoder and reuse info.
    int size = info.size, flags = info.flags, offset = info.offset;
    long pts = info.presentationTimeUs;
    try {
      if (size > 0 && (flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
        ByteBuffer data = codec.getOutputBuffer(index);
        if (decode) {
          Range range = pending.remove();
          check(size == pcm.length && Math.abs(pts - range.timeUs) <= 1);
          if (marker != null) {
            data.order(ByteOrder.nativeOrder());
            for (int i = 0; i < BLOCK; i++) {
              int value = Math.abs((int)data.getShort(offset + i * stride));
              if (value > marker.peak) {
                marker.peakFrame = frames + i;
                marker.peak = value;
              }
            }
            frames += BLOCK;
          } else {
            data.position(offset + range.skip * stride);
            feed(null, range.silence);
            feed(data, range.count);
          }
        } else {
          if (marker != null) {
            byte[] packet = new byte[size];
            data.position(offset);
            data.get(packet);
            marker.encoded.add(packet);
          } else {
            check(track >= 0);
            // AAC-LC output consists of fixed 1024-frame units, including
            // padded drain units for which some encoders repeat their PTS.
            info.presentationTimeUs = timeUs(outputBlocks * BLOCK);
            muxer.writeSampleData(track, data, info);
          }
          outputBlocks++;
        }
      }
      if ((flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
        if (decode) decoded = true; else encoded = true;
      }
    } finally {
      codec.releaseOutputBuffer(index, false);
    }
    return true;
  }

  private void feed(ByteBuffer input, long count) {
    while (count > 0) {
      int take = (int)Math.min(BLOCK - used, count);
      if (input == null) Arrays.fill(pcm, used * stride, (used + take) * stride, (byte)0);
      else input.get(pcm, used * stride, take * stride);
      used += take;
      frames += take;
      count -= take;
      if (used == BLOCK) flush();
    }
  }

  private void flush() {
    int index = inputIndex(false);
    ByteBuffer input = encoder.getInputBuffer(index);
    input.clear();
    input.put(pcm, 0, used * stride);
    encoder.queueInputBuffer(index, 0, used * stride, timeUs(submittedFrames), 0);
    submittedFrames += used;
    used = 0;
    while (drain(false, 0)) { /* bound codec backpressure */ }
  }

  long finish() {
    end(true);
    check(pending.isEmpty() && frames > 0);
    if (used > 0) flush();
    end(false);
    check(outputBlocks > 0 && timeUs(outputBlocks * BLOCK) + firstUs >= timeUs(frames) - 2);
    muxer.stop();
    muxer.release();
    muxer = null;
    return file.length();
  }

  void cancel() { cancelled = true; }

  @Override public void close() {
    cancel();
    try { if (decoder != null) decoder.release(); }
    finally {
      try { if (encoder != null) encoder.release(); }
      finally { if (muxer != null) muxer.release(); }
    }
  }
}
