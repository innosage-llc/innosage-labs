package co.innosage.recorderdraft

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import androidx.core.content.FileProvider
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.InputStreamReader
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

internal const val MARKDOWN = "text/markdown"
internal fun transcriptMime(name: String) = when {
  name.endsWith(".srt") -> "application/x-subrip"
  name.endsWith(".md") -> MARKDOWN
  else -> throw IllegalArgumentException("Unsupported transcript attachment")
}

// Some Android versions report application/octet-stream for .md. WebAPK uses the
// resolver as well as ACTION_SEND's type when constructing the multipart File.
class TranscriptProvider : FileProvider() {
  override fun getType(uri: Uri): String = transcriptMime(requireNotNull(uri.lastPathSegment))
}

private object ShareTranscript : AppContextActivityResultContract<String, Unit> {
  override fun createIntent(context: Context, input: String): Intent {
    val attachment = Uri.parse(input)
    val send = Intent(Intent.ACTION_SEND).apply {
      type = transcriptMime(requireNotNull(attachment.lastPathSegment))
      putExtra(Intent.EXTRA_STREAM, attachment)
      clipData = ClipData.newUri(context.contentResolver, "Transcript", attachment)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    return Intent.createChooser(send, null)
  }
  override fun parseResult(input: String, resultCode: Int, intent: Intent?) = Unit
}

// This launcher reports the outcome to a surviving JS screen. The private Activity,
// rather than this transient Expo callback, owns the actual picker and write.
private object CreateTranscript : AppContextActivityResultContract<String, Int> {
  override fun createIntent(context: Context, input: String): Intent {
    val snapshot = File(input)
    return Intent(context, SaveTranscriptActivity::class.java)
      .putExtra("job", requireNotNull(snapshot.parentFile).name)
      .putExtra("filename", snapshot.name)
  }

  override fun parseResult(input: String, resultCode: Int, intent: Intent?) = resultCode
}

private fun pruneSnapshots(root: File) {
  val cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000
  root.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { it.deleteRecursively() }
}

private fun snapshotRoots(context: Context) = listOf(
  File(context.cacheDir, "transcript-shares"), File(context.noBackupFilesDir, "transcript-saves")
)

// Older Android exports predate ownership markers. Their Markdown header includes
// the recording or import instant. Only use it when it identifies one Library item.
private fun legacyExportDate(context: Context, recordingName: String): String? {
  val prefix = Regex("^(Recording|Import)-([0-9]+)-").find(recordingName) ?: return null
  val millis = prefix.groupValues[2].toLongOrNull() ?: return null
  val library = File(context.filesDir, "recordings")
  val names = library.list() ?: return null
  if (names.any { it != recordingName && it.endsWith(".m4a") && it.startsWith(prefix.value) }) return null
  val formatter = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
    timeZone = TimeZone.getTimeZone("UTC")
  }
  val label = if (prefix.groupValues[1] == "Import") "Imported" else "Recorded"
  return "$label: " + formatter.format(Date(millis))
}

private fun matchesLegacyExport(directory: File, dateLine: String?): Boolean {
  if (dateLine == null) return false
  val snapshot = directory.listFiles()?.singleOrNull { it.isFile && it.name.endsWith(".md") } ?: return false
  // The generated label is capped at 52 Unicode scalars. Bound inspection to the header prefix regardless of transcript size.
  val header = CharArray(256)
  val count = snapshot.bufferedReader().use { it.read(header) }
  if (count <= 0) return false
  val lines = String(header, 0, count).split('\n', limit = 4)
  return lines.size == 4 && lines[0].startsWith("# ") && lines[1].isEmpty() && lines[2] == dateLine
}

private fun stageSnapshot(root: File, filename: String, markdown: String, recordingName: String): File {
  pruneSnapshots(root)
  val directory = File(root, UUID.randomUUID().toString())
  check(directory.mkdirs())
  try {
    File(directory, ".recording-name").writeText(recordingName)
    return File(directory, filename).also { snapshot ->
      snapshot.outputStream().use { output ->
        output.write(markdown.toByteArray(Charsets.UTF_8))
        output.fd.sync()
      }
    }
  } catch (error: Exception) {
    directory.deleteRecursively()
    throw error
  }
}

class TranscriptExportModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RecorderTranscriptExport")
    lateinit var share: AppContextActivityResultLauncher<String, Unit>
    lateinit var create: AppContextActivityResultLauncher<String, Int>
    RegisterActivityContracts {
      share = registerForActivityResult(ShareTranscript)
      create = registerForActivityResult(CreateTranscript)
    }
    AsyncFunction("readSidecar") { name: String ->
      require(File(name).name == name && listOf(".m4a.original.txt", ".m4a.revision.txt", ".m4a.speakers.json").any { name.endsWith(it) })
      val root = appContext.persistentFilesDirectory
      val context = appContext.reactContext
      val isolated = context != null && (context.packageName == "co.innosage.labs.airecorder.cameraverify" ||
        (Regex("""co\.innosage\.labs\.airecorder\.main\.c[a-f0-9]{12}""").matches(context.packageName) &&
          (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0))
      val interview = isolated &&
        Regex("""interview-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}\.m4a\.(?:original\.txt|revision\.txt|speakers\.json)""").matches(name)
      val file = File(File(root, if (interview) "recorder-interview-audio" else "recordings"), name)
      if (interview) {
        // The bridge's one hidden audio derivative has a fixed local owner. Do not
        // accept a caller-supplied directory or follow a path outside that owner.
        require(file.canonicalFile == File(File(root.canonicalFile, "recorder-interview-audio"), name))
      }
      if (file.isMissing()) null else file.inputStream().use { InputStreamReader(it, Charsets.UTF_8.newDecoder()).readText() }
    }
    AsyncFunction("pruneSnapshots") Coroutine { ->
      withContext(Dispatchers.IO) { snapshotRoots(requireNotNull(appContext.reactContext)).forEach(::pruneSnapshots) }
    }
    AsyncFunction("forgetSnapshots") Coroutine { recordingName: String ->
      withContext(Dispatchers.IO) {
        val context = requireNotNull(appContext.reactContext)
        val legacyDate = legacyExportDate(context, recordingName)
        for (root in snapshotRoots(context)) {
          if (root.isMissing()) continue
          for (entry in checkNotNull(root.listFiles())) {
            val marker = File(entry, ".recording-name")
            val owned = if (marker.isMissing()) matchesLegacyExport(entry, legacyDate)
              else marker.readText() == recordingName
            if (owned) check(entry.deleteRecursively())
          }
        }
      }
    }
    AsyncFunction("exportMarkdown") Coroutine { filename: String, markdown: String, save: Boolean, recordingName: String ->
      require(recordingName.endsWith(".m4a") && File(recordingName).name == recordingName)
      require(File(filename).name == filename)
      transcriptMime(filename)
      val context = requireNotNull(appContext.reactContext)
      val snapshot = withContext(Dispatchers.IO) {
        val root = if (save) File(context.noBackupFilesDir, "transcript-saves") else File(context.cacheDir, "transcript-shares")
        stageSnapshot(root, filename, markdown, recordingName)
      }
      if (save) {
        when (create.launch(snapshot.path)) {
          Activity.RESULT_OK -> "saved"
          Activity.RESULT_CANCELED -> "cancelled"
          SaveTranscriptActivity.OCCUPIED -> "occupied"
          SaveTranscriptActivity.INCOMPLETE -> "incomplete"
          else -> throw IllegalStateException("Could not write the selected document.")
        }
      } else {
        val attachment = FileProvider.getUriForFile(context, context.packageName + ".transcripts", snapshot)
        try {
          share.launch(attachment.toString())
        } finally {
          // A receiving process can open its grant after the chooser returns.
          snapshot.parentFile?.setLastModified(System.currentTimeMillis())
        }
        "dismissed"
      }
    }
  }
}
