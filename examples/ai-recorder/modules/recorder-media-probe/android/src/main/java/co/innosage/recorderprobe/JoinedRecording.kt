package co.innosage.recorderprobe

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.*
import expo.modules.kotlin.Promise
import java.io.File

@OptIn(UnstableApi::class)
internal object JoinedRecording {
  private fun duration(file: File, video: Boolean): Long = MediaMetadataRetriever().use { retriever ->
    retriever.setDataSource(file.path)
    val required = if (video) MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO else MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO
    require(retriever.extractMetadata(required) == "yes")
    requireNotNull(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)).toLong().also { require(it > 0) }
  }

  fun render(context: Context, inputs: List<String>, output: String, video: Boolean, result: Promise) {
    fun local(uri: String): File {
      val value = Uri.parse(uri)
      require(value.scheme == "file")
      return File(requireNotNull(value.path)).canonicalFile
    }
    val root = context.filesDir.canonicalFile
    val sources = inputs.map { local(it) }
    val target = local(output)
    require(sources.size >= 2 && sources.distinct().size == sources.size)
    require(target.parentFile == File(root, "recorder-joins") && !target.exists())
    require(target.extension == (if (video) "mp4" else "m4a"))
    val folder = File(root, if (video) "recorder-interviews" else "recordings")
    require(sources.all { it.parentFile == folder && it.isFile })
    val lengths = sources.map { duration(it, video) }
    val types = if (video) setOf(C.TRACK_TYPE_VIDEO, C.TRACK_TYPE_AUDIO) else setOf(C.TRACK_TYPE_AUDIO)
    val sequence = EditedMediaItemSequence.Builder(types)
    sources.forEach { source ->
      sequence.addItem(EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(source))).setRemoveVideo(!video).build())
    }
    val composition = Composition.Builder(sequence.build())
    if (video) {
      val portrait = MediaMetadataRetriever().use {
        it.setDataSource(sources.first().path)
        val width = it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toInt() ?: 1280
        val height = it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toInt() ?: 720
        val rotated = it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) in listOf("90", "270")
        (height > width) != rotated
      }
      val fit = Presentation.createForWidthAndHeight(if (portrait) 720 else 1280, if (portrait) 1280 else 720,
        Presentation.LAYOUT_SCALE_TO_FIT)
      composition.setEffects(Effects(emptyList(), listOf(fit)))
    }
    val transformer = Transformer.Builder(context).setAudioMimeType(MimeTypes.AUDIO_AAC)
      .setVideoMimeType(MimeTypes.VIDEO_H264).addListener(object : Transformer.Listener {
        override fun onCompleted(c: Composition, r: ExportResult) {
          runCatching {
            check(kotlin.math.abs(duration(target, video) - lengths.sum()) < 250L)
            result.resolve(lengths)
          }.onFailure { result.reject("JOIN_INVALID", "The combined file could not be verified.", it) }
        }
        override fun onError(c: Composition, r: ExportResult, error: ExportException) {
          result.reject("JOIN_FAILED", "Could not save this session.", error)
        }
      }).build()
    transformer.start(composition.build(), target.path)
  }
}
