package co.innosage.recorderinterview

import android.content.Context
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.transformer.*
import java.io.File
import java.nio.ByteBuffer
import java.nio.file.Files
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

// Only accepts a private, validated Library identifier. The bridge never takes a path.
@OptIn(UnstableApi::class)
internal class SmallerVideoJob(val id: String, private val context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private val store = InterviewStore(context.filesDir)
  private val sizes = context.getSharedPreferences("interview-copy-sizes", Context.MODE_PRIVATE)
  @Volatile var progress = 0
    private set
  @Volatile private var cancelled = false
  private var encoder: Transformer? = null
  private val holder = ProgressHolder()

  @Synchronized fun cancel() {
    if (progress < 100) cancelled = true
  }

  private data class Media(val width: Int, val height: Int, val audio: String?)

  // Media3 normally copies AAC for a video-only edit. Refuse a truncated file
  // or an unexpected audio encode before publishing it to Library.
  private fun inspect(file: File, hashAudio: Boolean): Media {
    val reader = MediaExtractor()
    try {
      reader.setDataSource(file.absolutePath)
      val tracks = (0 until reader.trackCount).associateWith { reader.getTrackFormat(it) }
      val video = tracks.values.single { it.getString(MediaFormat.KEY_MIME)!!.startsWith("video/") }
      val rotation = if (video.containsKey(MediaFormat.KEY_ROTATION)) video.getInteger(MediaFormat.KEY_ROTATION) else 0
      val w = video.getInteger(MediaFormat.KEY_WIDTH)
      val h = video.getInteger(MediaFormat.KEY_HEIGHT)
      val sounds = tracks.filterValues { it.getString(MediaFormat.KEY_MIME)!!.startsWith("audio/") }
      val audio = if (hashAudio && sounds.isNotEmpty()) {
        reader.selectTrack(sounds.keys.single())
        val buffer = ByteBuffer.allocateDirect(65536)
        val digest = MessageDigest.getInstance("SHA-256")
        var count = 0
        // AAC priming can have a negative timestamp. Only the track index signals EOF.
        while (reader.sampleTrackIndex >= 0) {
          check(!cancelled)
          buffer.clear()
          val size = reader.readSampleData(buffer, 0)
          check(size > 0 && size <= buffer.capacity())
          buffer.position(0)
          buffer.limit(size)
          digest.update(buffer)
          count++
          if (!reader.advance()) break
        }
        check(count > 0)
        android.util.Base64.encodeToString(digest.digest(), android.util.Base64.NO_WRAP)
      } else null
      return if (rotation % 180 == 0) Media(w, h, audio) else Media(h, w, audio)
    } finally { reader.release() }
  }

  fun start(bits: Double, done: (Map<String, Any>) -> Unit) {
    val source = store.findSaved(id)
    if (source == null || bits !in listOf(1.5, 2.0, 2.5)) {
      done(mapOf("error" to "unavailable"))
      return
    }
    val scratch = File(context.cacheDir, "smaller-${UUID.randomUUID()}.mp4")
    var finishing = false
    fun finish(error: String?) {
      if (finishing) return
      finishing = true
      encoder = null
      Thread {
        val result = try {
          when {
            cancelled -> mapOf("error" to "cancelled")
            error != null -> mapOf("error" to error)
            scratch.length() >= source.length() -> mapOf("error" to "notSmaller")
            else -> commit(source, scratch)
          }
        } catch (_: Exception) {
          mapOf("error" to if (cancelled) "cancelled" else "failed")
        } finally { scratch.delete() }
        main.post { done(result) }
      }.start()
    }
    val poll = object : Runnable {
      override fun run() {
        val current = encoder ?: return
        if (cancelled) {
          runCatching { current.cancel() }
          finish("cancelled")
          return
        }
        if (current.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) {
          progress = holder.progress.coerceIn(0, 99)
        }
        main.postDelayed(this, 250)
      }
    }
    fun encode(mime: String, bitrate: Int) {
      if (cancelled) { finish("cancelled"); return }
      fun retry() {
        if (mime == MimeTypes.VIDEO_H265 && (!scratch.exists() || scratch.delete())) {
          encode(MimeTypes.VIDEO_H264, bitrate)
        } else finish("failed")
      }
      try {
        // Variable bitrate lets predictable black camera pauses take very few
        // bits without dropping frames or changing the source audio clock.
        val settings = VideoEncoderSettings.Builder().setBitrate(bitrate).setMaxBFrames(0)
          .setBitrateMode(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR).build()
        // Media3 can otherwise silently shrink unsupported dimensions. Retry
        // the codec instead, then verify the resulting display dimensions.
        val factory = DefaultEncoderFactory.Builder(context).setEnableFallback(false)
          .setRequestedVideoEncoderSettings(settings).build()
        val transformer = Transformer.Builder(context).setEncoderFactory(factory).setVideoMimeType(mime)
          .addListener(object : Transformer.Listener {
            override fun onCompleted(c: Composition, result: ExportResult) { finish(null) }
            override fun onError(c: Composition, result: ExportResult, e: ExportException) {
              main.removeCallbacks(poll)
              encoder = null
              retry()
            }
          }).build()
        encoder = transformer
        transformer.start(MediaItem.fromUri(Uri.fromFile(source)), scratch.absolutePath)
        main.post(poll)
      } catch (_: Exception) { retry() }
    }
    Thread {
      try {
        val media = inspect(source, false)
        val rate = (bits * media.width * media.height).toInt()
        main.post { encode(MimeTypes.VIDEO_H265, rate) }
      } catch (_: Exception) { main.post { finish("failed") } }
    }.start()
  }

  private fun commit(source: File, scratch: File): Map<String, Any> {
    val duration = SessionExport.duration(scratch)
    val bytes = source.length()
    check(scratch.length() > 0 && duration > 0 && kotlin.math.abs(duration - SessionExport.duration(source)) < 80)
    check(inspect(source, true) == inspect(scratch, true))
    val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(Date())
    val name = "interview-$stamp-${UUID.randomUUID().toString().take(8)}.mp4"
    val destination = store.outputFor(name)
    synchronized(this) { check(!cancelled); progress = 100 }
    check(!destination.exists() && sizes.edit().putLong(name, bytes).commit())
    try {
      Files.move(scratch.toPath(), destination.toPath())
    } catch (e: Exception) {
      sizes.edit().remove(name).apply()
      throw e
    }
    return mapOf("id" to name, "createdAt" to destination.lastModified(), "durationMs" to duration,
      "sizeBytes" to destination.length(), "originalVideoBytes" to bytes, "hasAudio" to VideoImport.hasAudio(destination))
  }
}
