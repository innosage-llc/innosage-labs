package co.innosage.recordervoice

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.SystemClock
import android.util.Base64
import java.nio.ByteBuffer
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractor
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig
import java.io.FileInputStream
import java.io.FileDescriptor
import java.security.MessageDigest
import java.io.File
import java.nio.ByteOrder

/** Decode a local enrollment clip or saved meeting. PCM is streamed to CAM++. */
internal object ClipFingerprint {
  private val libraryName = Regex("(?:Recording|Import)-[0-9]+-[a-fA-F0-9-]{36}\\.m4a")
  private val takeName = Regex("Enrollment-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.m4a")

  private fun isTake(context: Context, source: File) =
    source.parentFile == File(context.cacheDir, "Audio").canonicalFile && takeName.matches(source.name)

  fun discardAbandonedTakes(context: Context) {
    // A fresh app runtime has no active form to own the previous process's recordings.
    File(context.cacheDir, "Audio").listFiles()?.filter { takeName.matches(it.name) && it.isFile }
      ?.forEach { it.delete() }
  }

  private fun file(context: Context, address: String, enrollment: Boolean = false): File {
    val uri = Uri.parse(address)
    require(uri.scheme == "file" && uri.authority.isNullOrEmpty() && uri.query == null && uri.fragment == null)
    val source = File(requireNotNull(uri.path)).canonicalFile
    val library = source.parentFile == File(context.filesDir, "recordings").canonicalFile && libraryName.matches(source.name)
    require((library || (enrollment && isTake(context, source))) && source.isFile && source.length() in 1L..536_870_912L)
    return source
  }

  fun takeDurationMillis(context: Context, address: String): Long? {
    val take = file(context, address, enrollment = true)
    require(isTake(context, take))
    val metadata = MediaMetadataRetriever()
    return try {
      metadata.setDataSource(take.path)
      metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
    } finally { metadata.release() }
  }

  fun extract(context: Context, address: String): FloatArray {
    val source = file(context, address, enrollment = true)
    require(source.length() <= 16_777_216L)
    return FileInputStream(source).use { media ->
      val model = model(context)
      try { window(media.fd, model, null) } finally { model.release() }
    }
  }

  private fun model(context: Context) = SpeakerEmbeddingExtractor(context.assets, SpeakerEmbeddingExtractorConfig(
    model = "campplus.onnx", numThreads = 1, debug = false, provider = "cpu"))

  data class Window(val speaker: String, val startMs: Long, val endMs: Long)

  fun match(context: Context, address: String, expectedHash: String, windows: List<Window>,
            references: Map<String, VoiceReference>, minimumCosine: Double, minimumLead: Double): List<String> {
    require(expectedHash.matches(Regex("[a-f0-9]{64}")) && windows.size in 1..16)
    val grouped = windows.groupBy { it.speaker }
    require(grouped.all { (id, list) -> id.matches(Regex("SPEAKER_0[1-8]")) && list.size <= 2 })
    var previousEnd = 0L
    for (w in windows) {
      require(w.startMs >= previousEnd && w.endMs <= 14_400_000 && w.endMs - w.startMs in 2000..5000)
      previousEnd = w.endMs
    }
    return verifiedAudio(context, address, expectedHash) { media ->
      val extractor = model(context)
      try {
        LocalSpeakerScorer(references).use { scorer ->
          windows.map { span ->
            media.channel.position(0)
            val samples = try { window(media.fd, extractor, span) }
              catch (_: InsufficientSpeech) { return@map "insufficient" }
            try { scorer.compare(samples, minimumCosine, minimumLead) } finally { samples.fill(0f) }
          }
        }
      } finally { extractor.release() }
    }
  }

  private fun <T> verifiedAudio(context: Context, address: String, expectedHash: String, use: (FileInputStream) -> T): T {
    require(expectedHash.matches(Regex("[a-f0-9]{64}")))
    val source = file(context, address)
    return FileInputStream(source).use { media ->
      val digest = MessageDigest.getInstance("SHA-256")
      val buffer = ByteArray(131072)
      while (true) {
        val n = media.read(buffer)
        if (n < 0) break
        digest.update(buffer, 0, n)
      }
      require(digest.digest().joinToString("") { "%02x".format(it) } == expectedHash) { "The saved audio has changed." }
      media.channel.position(0)
      use(media)
    }
  }

  private fun verifiedBounds(start: Long, end: Long): Window {
    require(start >= 0 && end in 0..14_400_000 && end - start in 2_000..5_000)
    return Window("", start, end)
  }

  fun excerptEmbedding(context: Context, address: String, hash: String, start: Long, end: Long): FloatArray {
    val bounds = verifiedBounds(start, end)
    return verifiedAudio(context, address, hash) { media ->
      val extractor = model(context)
      try { window(media.fd, extractor, bounds) } finally { extractor.release() }
    }
  }

  /** A bounded in-memory WAV lets the normal Android player stop precisely at the excerpt end. */
  fun excerptAudio(context: Context, address: String, hash: String, start: Long, end: Long): String {
    val bounds = verifiedBounds(start, end)
    return verifiedAudio(context, address, hash) { media ->
      val wav = ByteBuffer.allocate(44 + ((end - start) * 96 * 2).toInt()).order(ByteOrder.LITTLE_ENDIAN)
      wav.position(44)
      var rate = 0
      readPcm(media.fd, bounds) { mono, hz ->
        require(rate == 0 || hz == rate)
        rate = hz
        mono.forEach { wav.putShort((it * 32768f).toInt().toShort()) }
      }
      val length = wav.position()
      wav.position(0)
      wav.put("RIFF".toByteArray(Charsets.US_ASCII)).putInt(length - 8)
      wav.put("WAVEfmt ".toByteArray(Charsets.US_ASCII)).putInt(16).putShort(1).putShort(1)
      wav.putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
      wav.put("data".toByteArray(Charsets.US_ASCII)).putInt(length - 44)
      "data:audio/wav;base64," + Base64.encodeToString(wav.array(), 0, length, Base64.NO_WRAP)
    }
  }

  private class IncompleteRange : IllegalArgumentException("The complete excerpt is unavailable.")
  internal class InsufficientSpeech : IllegalArgumentException("Choose a clear 2–30 second single-speaker clip.")

  private fun window(fd: FileDescriptor, extractor: SpeakerEmbeddingExtractor, bounds: Window?): FloatArray {
    val stream = extractor.createStream()
    try {
      var samples = 0L
      var energy = 0.0
      readPcm(fd, bounds) { mono, rate ->
        samples += mono.size
        for (value in mono) energy += value.toDouble() * value
        stream.acceptWaveform(mono, rate)
      }
      if (samples == 0L || energy / samples <= 0.000001) throw InsufficientSpeech()
      stream.inputFinished()
      if (!extractor.isReady(stream)) throw InsufficientSpeech()
      check(extractor.dim() == 192)
      return extractor.compute(stream)
    } finally { stream.release() }
  }

  private fun readPcm(fd: FileDescriptor, bounds: Window?, consume: (FloatArray, Int) -> Unit) {
    val input = MediaExtractor()
    try {
      input.setDataSource(fd)
      val track = (0 until input.trackCount).single { input.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true }
      input.selectTrack(track)
      val format = input.getTrackFormat(track)
      val mime = requireNotNull(format.getString(MediaFormat.KEY_MIME))
      val durationUs = format.getLong(MediaFormat.KEY_DURATION)
      if (bounds == null) require(durationUs in 2_000_000..30_100_000)
      else {
        if (bounds.endMs * 1000 > durationUs + 1000) throw IncompleteRange()
        // Give the AAC decoder preroll. Seeking exactly to a word can discard its first audio packet.
        // The PCM reader still admits only frames inside the original timestamps.
        val seekUs = bounds.startMs * 1000 - 250_000
        if (seekUs > 0) input.seekTo(seekUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
      }
      decode(input, format, mime, bounds, consume)
    } finally { input.release() }
  }

  private fun decode(input: MediaExtractor, format: MediaFormat, mime: String, bounds: Window?, consume: (FloatArray, Int) -> Unit) {
    val codec = MediaCodec.createDecoderByType(mime)
    val deadline = SystemClock.elapsedRealtime() + 35_000
    try {
      codec.configure(format, null, null, 0)
      codec.start()
      var inputEnded = false
      var total = 0L
      var rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
      val info = MediaCodec.BufferInfo()
      while (SystemClock.elapsedRealtime() < deadline) {
        if (!inputEnded) {
          val index = codec.dequeueInputBuffer(10_000)
          if (index >= 0) {
            val buffer = requireNotNull(codec.getInputBuffer(index))
            val bytes = input.readSampleData(buffer, 0)
            inputEnded = bytes < 0
            codec.queueInputBuffer(index, 0, bytes.coerceAtLeast(0), if (inputEnded) 0 else input.sampleTime,
              if (inputEnded) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
            if (!inputEnded) input.advance()
          }
        }
        when (val index = codec.dequeueOutputBuffer(info, 10_000)) {
          MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            val pcm = codec.outputFormat
            rate = pcm.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            channels = pcm.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            require(!pcm.containsKey(MediaFormat.KEY_PCM_ENCODING) || pcm.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_16BIT)
          }
          in 0..Int.MAX_VALUE -> {
            try {
              require(rate in 8000..96000 && channels in 1..2)
              if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                val buf = requireNotNull(codec.getOutputBuffer(index)).duplicate().order(ByteOrder.nativeOrder())
                buf.position(info.offset)
                buf.limit(info.offset + info.size)
                require(info.size % (2 * channels) == 0)
                val frameCount = info.size / (2 * channels)
                fun frameAt(ms: Long): Int = (((ms * 1000 - info.presentationTimeUs) * rate + 999_999L) /
                  1_000_000L).coerceIn(0, frameCount.toLong()).toInt()
                val first = bounds?.let { frameAt(it.startMs) } ?: 0
                val end = bounds?.let { frameAt(it.endMs) } ?: frameCount
                buf.position(info.offset + first * 2 * channels)
                val mono = FloatArray(end - first)
                for (i in mono.indices) {
                  var sum = 0
                  repeat(channels) { sum += buf.short.toInt() }
                  mono[i] = sum / (32768f * channels)
                }
                total += mono.size
                require(total <= rate * 30.1)
                if (mono.isNotEmpty()) consume(mono, rate)
              }
            } finally { codec.releaseOutputBuffer(index, false) }
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0 ||
                (bounds != null && info.presentationTimeUs >= bounds.endMs * 1000)) {
              val expected = bounds?.let { rate * (it.endMs - it.startMs) / 1000L } ?: rate * 2L
              if (total < expected - 1) {
                if (bounds != null) throw IncompleteRange()
                throw InsufficientSpeech()
              }
              return
            }
          }
        }
      }
      throw IllegalStateException("Clip decoding timed out.")
    } finally { codec.release() }
  }
}
