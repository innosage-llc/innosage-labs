package co.innosage.recorderprobe

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import java.io.ByteArrayOutputStream
import java.io.File

class MeetingFileProvider : FileProvider()

internal object MeetingFiles {
  fun frame(root: File, uri: String, ms: Long): String {
    val source = Uri.parse(uri)
    val file = File(requireNotNull(source.path)).canonicalFile
    require(ms >= 0 && source.scheme == "file" && file.extension == "mp4" &&
      file.parentFile == File(root.canonicalFile, "recorder-interviews"))
    val decoder = MediaMetadataRetriever()
    try {
      decoder.setDataSource(file.path)
      val image = requireNotNull(decoder.getFrameAtTime(ms * 1000, MediaMetadataRetriever.OPTION_CLOSEST))
      try {
        val output = ByteArrayOutputStream()
        check(image.compress(Bitmap.CompressFormat.JPEG, 90, output))
        return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
      } finally { image.recycle() }
    } finally { decoder.release() }
  }

  private fun mime(file: File) = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension)
    ?: if (file.extension == "srt") "application/x-subrip" else "application/octet-stream"

  fun send(host: Activity, paths: List<String>, save: Boolean, folder: String?): String? {
    val root = File(host.cacheDir.canonicalFile, "meeting-shares")
    val files = paths.map {
      val uri = Uri.parse(it)
      val file = File(requireNotNull(uri.path)).canonicalFile
      require(uri.scheme == "file" && file.isFile && file.parentFile?.parentFile == root)
      file
    }
    require(files.isNotEmpty())
    if (save) {
      val tree = Uri.parse(requireNotNull(folder))
      val parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
      val resolver = host.contentResolver
      for (file in files) {
        val dest = requireNotNull(DocumentsContract.createDocument(resolver, parent, mime(file), file.name))
        try {
          requireNotNull(resolver.openOutputStream(dest)).use { out ->
            file.inputStream().use { check(it.copyTo(out) == file.length()) }
          }
        } catch (failure: Exception) {
          val removed = runCatching { DocumentsContract.deleteDocument(resolver, dest) }.getOrDefault(false)
          if (!removed) {
            // Providers may rename the file on collision. Report the actual display name when available.
            val column = android.provider.OpenableColumns.DISPLAY_NAME
            return runCatching {
              resolver.query(dest, arrayOf(column), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
              }
            }.getOrNull()?.takeIf { it.isNotBlank() } ?: file.name
          }
          throw failure
        }
      }
      return null
    }
    val streams = ArrayList(files.map { FileProvider.getUriForFile(host, host.packageName + ".recorder.meeting", it) })
    val intent = Intent(if (streams.size == 1) Intent.ACTION_SEND else Intent.ACTION_SEND_MULTIPLE)
    intent.type = files.map { mime(it) }.distinct().singleOrNull() ?: "*/*"
    if (streams.size == 1) intent.putExtra(Intent.EXTRA_STREAM, streams.first())
    else intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, streams)
    intent.clipData = ClipData.newUri(host.contentResolver, "Recording", streams.first()).apply {
      streams.drop(1).forEach { addItem(ClipData.Item(it)) }
    }
    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    host.startActivity(Intent.createChooser(intent, "Share files"))
    return null
  }
}
