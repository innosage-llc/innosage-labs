package co.innosage.recorderinterview

import android.content.Context
import android.media.MediaMetadataRetriever
import android.system.Os
import java.io.File
import java.nio.file.Files
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

/** Adopt only the private, completed picker copy. The original URI is never moved. */
internal object VideoImport {
  private val pickerName = Regex("""[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(mp4|mov)""", RegexOption.IGNORE_CASE)

  fun entry(context: Context, file: File): Map<String, Any>? {
    val duration = SessionExport.duration(file)
    if (duration <= 0) return null
    val fields = mutableMapOf<String, Any>("id" to file.name, "createdAt" to file.lastModified(),
      "durationMs" to duration, "sizeBytes" to file.length())
    val bytes = context.getSharedPreferences("interview-copy-sizes", 0).getLong(file.name, 0L)
    if (bytes > 0) fields["originalVideoBytes"] = bytes
    context.getSharedPreferences("interview-imports", 0).getString(file.name, null)?.let {
      fields["importName"] = it
    }
    if (bytes > 0 || fields.containsKey("importName")) fields["hasAudio"] = hasAudio(file)
    return fields
  }

  fun hasAudio(file: File) = runCatching {
    MediaMetadataRetriever().use {
      it.setDataSource(file.path)
      it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes"
    }
  }.getOrDefault(false)

  fun save(context: Context, cacheName: String, label: String): Map<String, Any>? {
    if (!pickerName.matches(cacheName)) return null
    val source = File(File(context.cacheDir.canonicalFile, "DocumentPicker"), cacheName)
    if (source.canonicalFile != source || !source.isFile || source.length() == 0L ||
        Os.stat(source.path).st_nlink.toLong() != 1L) return null
    val ext = source.extension.lowercase(Locale.ROOT)
    if (!label.endsWith(".$ext", true) || label.toByteArray().size > 1024) return null
    val playable = runCatching {
      MediaMetadataRetriever().use {
        it.setDataSource(source.path)
        it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes" &&
          (it.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0) > 0 &&
          it.getScaledFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 96, 96)?.also { frame -> frame.recycle() } != null
      }
    }.getOrDefault(false)
    if (!playable) return null
    val store = InterviewStore(context.filesDir)
    store.prepare()
    val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(Date())
    val token = UUID.randomUUID().toString().take(8)
    val id = "interview-$stamp-$token.$ext"
    val target = store.outputFor(id)
    check(!target.exists())
    val names = context.getSharedPreferences("interview-imports", 0)
    check(names.edit().putString(id, label).commit())
    var moved = false
    try {
      Files.move(source.toPath(), target.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE)
      moved = true
      return checkNotNull(entry(context, target))
    } catch (error: Exception) {
      if (moved) target.delete()
      names.edit().remove(id).apply()
      throw error
    }
  }
}
