package co.innosage.recorderprobe

import android.app.Application
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.SystemClock
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

class RecorderMediaProbeModule : Module() {
  private val editLock = Any()
  private val fullscreenAccessibility = FullscreenPlaybackAccessibility()
  private var application: Application? = null
  @Volatile private var edit: Pair<String, EditedAudio>? = null

  private fun active(target: String): EditedAudio = requireNotNull(edit?.takeIf { it.first == target }).second

  private fun closeEdit(target: String?) {
    synchronized(editLock) {
      val current = edit ?: return
      if (target == null || current.first == target) {
        edit = null
        current.second.close()
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("RecorderMediaProbe")
    AsyncFunction("joinRecording") { inputs: List<String>, output: String, video: Boolean, result: expo.modules.kotlin.Promise ->
      JoinedRecording.render(requireNotNull(appContext.reactContext), inputs, output, video, result)
    }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
    OnCreate {
      application = appContext.reactContext?.applicationContext as? Application
      application?.registerActivityLifecycleCallbacks(fullscreenAccessibility)
    }
    AsyncFunction("beginAudioEdit") Coroutine { target: String, rate: Int, channels: Int, config: ByteArray ->
      withContext(Dispatchers.IO) {
        val uri = Uri.parse(target)
        val file = File(requireNotNull(uri.path)).canonicalFile
        val cache = requireNotNull(appContext.reactContext).cacheDir.canonicalFile
        require(uri.scheme == "file" && file.parentFile == File(cache, "recorder-audio-stage") &&
          Regex("""[a-f0-9-]{36}\.pending\.m4a""", RegexOption.IGNORE_CASE).matches(file.name))
        synchronized(editLock) {
          check(edit == null)
          edit = target to EditedAudio(file, rate, channels, config)
        }
      }
    }
    AsyncFunction("appendAudioEdit") Coroutine { target: String, chunk: ByteArray ->
      withContext(Dispatchers.IO) { synchronized(editLock) { active(target).append(chunk) } }
    }
    AsyncFunction("finishAudioEdit") Coroutine { target: String ->
      withContext(Dispatchers.IO) {
        synchronized(editLock) {
          val session = active(target)
          mapOf("size" to session.finish(), "frames" to session.frames, "firstUs" to session.firstUs)
        }
      }
    }
    Function("cancelAudioEdit") { target: String -> edit?.takeIf { it.first == target }?.second?.cancel() }
    AsyncFunction("closeAudioEdit") Coroutine { target: String ->
      withContext(Dispatchers.IO) { closeEdit(target) }
    }
    OnDestroy {
      application?.unregisterActivityLifecycleCallbacks(fullscreenAccessibility)
      application = null
      edit?.second?.cancel()
      closeEdit(null)
    }
    AsyncFunction("meetingFrame") Coroutine { uri: String, ms: Long ->
      withContext(Dispatchers.IO) { MeetingFiles.frame(requireNotNull(appContext.reactContext).filesDir, uri, ms) }
    }
    AsyncFunction("copyInstructions") Coroutine { text: String ->
      withContext(Dispatchers.Main) {
        val clipboard = requireNotNull(appContext.reactContext).getSystemService(android.content.ClipboardManager::class.java)
        requireNotNull(clipboard).setPrimaryClip(android.content.ClipData.newPlainText("Instructions", text))
      }
    }
    AsyncFunction("sendFiles") Coroutine { paths: List<String>, save: Boolean, folder: String? ->
      val host = requireNotNull(appContext.currentActivity)
      withContext(if (save) Dispatchers.IO else Dispatchers.Main) { MeetingFiles.send(host, paths, save, folder) }
    }
    AsyncFunction("waveformPeaks") Coroutine { uri: String, bins: Int ->
      withContext(Dispatchers.IO) {
        RecordingWaveform.peaks(requireNotNull(appContext.reactContext).filesDir, uri, bins)
      }
    }
    AsyncFunction("decodedSamples") Coroutine { uri: String ->
      withContext(Dispatchers.IO) {
        val source = Uri.parse(uri)
        val cache = requireNotNull(appContext.reactContext).cacheDir.canonicalPath
        val file = source.path?.let { File(it).canonicalFile }
        if (source.scheme != "file" || file == null || !file.path.startsWith(cache + File.separator)) 0
        else try { probe(file) } catch (_: Exception) { 0 }
      }
    }
  }

  private fun probe(file: File): Int {
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(file.path)
      val track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: return 0
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      val decoder = MediaCodec.createDecoderByType(requireNotNull(format.getString(MediaFormat.KEY_MIME)))
      try {
        decoder.configure(format, null, null, 0)
        decoder.start()
        val info = MediaCodec.BufferInfo()
        val deadline = SystemClock.elapsedRealtime() + 3000
        var packets = 0
        var draining = false
        while (SystemClock.elapsedRealtime() < deadline) {
          if (!draining) {
            val index = decoder.dequeueInputBuffer(10000)
            if (index >= 0) {
              val input = requireNotNull(decoder.getInputBuffer(index))
              val size = if (packets < 32) extractor.readSampleData(input, 0) else -1
              draining = size < 0
              decoder.queueInputBuffer(index, 0, maxOf(0, size), maxOf(0L, extractor.sampleTime),
                if (draining) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
              if (!draining) { packets++; extractor.advance() }
            }
          }
          val output = decoder.dequeueOutputBuffer(info, 10000)
          if (output >= 0) {
            decoder.releaseOutputBuffer(output, false)
            if (info.size > 0 && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) return info.size / 2
            if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
          }
        }
      } finally { decoder.release() }
    } finally { extractor.release() }
    return 0
  }
}
