package co.innosage.recorderprobe

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.SystemClock
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.io.File
import java.nio.ByteOrder
import kotlin.math.abs

internal object RecordingWaveform {
  suspend fun peaks(files: File, uri: String, bins: Int): List<Double> {
    val source = Uri.parse(uri)
    if (source.scheme != "file" || bins !in 1..128) return emptyList()
    val file = source.path?.let { File(it).canonicalFile } ?: return emptyList()
    if (file.parentFile != File(files, "recordings").canonicalFile) return emptyList()

    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(file.path)
      val track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: return emptyList()
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      if (!format.containsKey(MediaFormat.KEY_DURATION)) return emptyList()
      val duration = format.getLong(MediaFormat.KEY_DURATION)
      if (duration <= 0) return emptyList()
      val decoder = MediaCodec.createDecoderByType(requireNotNull(format.getString(MediaFormat.KEY_MIME)))
      try {
        decoder.configure(format, null, null, 0)
        decoder.start()
        return readPeaks(extractor, decoder, format, duration, bins)
      } finally {
        decoder.release()
      }
    } finally {
      extractor.release()
    }
  }

  private suspend fun readPeaks(
    extractor: MediaExtractor, decoder: MediaCodec, format: MediaFormat, duration: Long, bins: Int
  ): List<Double> {
    val peaks = DoubleArray(bins)
    val info = MediaCodec.BufferInfo()
    var encoding = AudioFormat.ENCODING_PCM_16BIT
    var rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
    var draining = false
    var firstTime: Long? = null
    var lastProgress = SystemClock.elapsedRealtime()

    while (SystemClock.elapsedRealtime() - lastProgress < 3000) {
      currentCoroutineContext().ensureActive()
      if (!draining) {
        val index = decoder.dequeueInputBuffer(10000)
        if (index >= 0) {
          val input = requireNotNull(decoder.getInputBuffer(index))
          val count = extractor.readSampleData(input, 0)
          draining = count < 0
          decoder.queueInputBuffer(index, 0, count.coerceAtLeast(0), extractor.sampleTime.coerceAtLeast(0),
            if (draining) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
          if (!draining) extractor.advance()
          lastProgress = SystemClock.elapsedRealtime()
        }
      }

      val output = decoder.dequeueOutputBuffer(info, 10000)
      if (output == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
        val outputFormat = decoder.outputFormat
        rate = outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        channels = outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        if (outputFormat.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
          encoding = outputFormat.getInteger(MediaFormat.KEY_PCM_ENCODING)
        }
      } else if (output >= 0) {
        try {
          if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
            if (channels !in 1..32 || rate <= 0 ||
                encoding !in listOf(AudioFormat.ENCODING_PCM_16BIT, AudioFormat.ENCODING_PCM_FLOAT)) return emptyList()
            val floating = encoding == AudioFormat.ENCODING_PCM_FLOAT
            val buffer = requireNotNull(decoder.getOutputBuffer(output)).order(ByteOrder.nativeOrder())
            buffer.limit(info.offset + info.size)
            buffer.position(info.offset)
            val frameCount = info.size / channels / (if (floating) 4 else 2)
            val startTime = firstTime ?: info.presentationTimeUs.also { firstTime = it }
            val start = (info.presentationTimeUs - startTime).toDouble()
            for (frame in 0 until frameCount) {
              val time = start + frame * 1000000.0 / rate
              val bin = (time / duration * bins).toInt().coerceIn(0, bins - 1)
              repeat(channels) {
                val sample = if (floating) buffer.float.toDouble() else buffer.short / 32768.0
                if (sample.isFinite()) peaks[bin] = maxOf(peaks[bin], abs(sample).coerceAtMost(1.0))
              }
            }
          }
        } finally {
          decoder.releaseOutputBuffer(output, false)
        }
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
          return if (firstTime == null) emptyList() else peaks.toList()
        }
        lastProgress = SystemClock.elapsedRealtime()
      }
    }
    return emptyList()
  }
}
