package co.innosage.recorderinterview

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.annotation.OptIn
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.media3.common.util.UnstableApi
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream

@OptIn(UnstableApi::class)
class RecorderInterviewModule : Module() {
  private var controller: InterviewCaptureController? = null
  private var sensorEpoch = 0
  @Volatile private var conversion: SmallerVideoJob? = null
  private var playback: InterviewPlayback? = null

  private fun withEpoch(state: Map<String, Any>) = state + ("sensorEpoch" to sensorEpoch)

  private fun enabled(): Boolean {
    val context = appContext.reactContext ?: return false
    if (Build.VERSION.SDK_INT < 29) return false
    val githubPackage = BuildConfig.RECORDER_GITHUB_CAMERA_PACKAGE
    if (githubPackage.isNotEmpty()) return context.packageName == githubPackage
    val mainPackage = BuildConfig.RECORDER_MAIN_CAMERA_PACKAGE
    if (mainPackage.isEmpty()) return context.packageName == "co.innosage.labs.airecorder.cameraverify"
    return context.packageName == mainPackage &&
      ((context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0)
  }

  private fun current(): InterviewCaptureController? {
    if (!enabled()) return null
    val activity = appContext.currentActivity as? ComponentActivity ?: return null
    val existing = controller
    if (existing?.activity() == activity) return existing
    existing?.dispose()
    return InterviewCaptureController(activity) { state -> sendEvent("captureChanged", withEpoch(state)) }
      .also { controller = it }
  }

  // A system camera permission dialog pauses the host Activity. Only an
  // already-running mic may survive that pause; a real background separately
  // requires the active microphone foreground service.
  private var permissionOwner: ComponentActivity? = null
  private val permissionLifecycle = LifecycleEventObserver { _, event ->
    if (event == Lifecycle.Event.ON_STOP) {
      endPermission()
      sensorEpoch++
      controller?.onBackground()
    }
  }

  private fun endPermission() {
    permissionOwner?.lifecycle?.removeObserver(permissionLifecycle)
    permissionOwner = null
  }

  private fun dispose() {
    endPermission()
    conversion?.cancel()
    playback?.close()
    playback = null
    controller?.dispose()
    controller = null
  }

  override fun definition() = ModuleDefinition {
    Name("RecorderInterview")
    Events("captureChanged")
    Constant("enabled") { enabled() }

    Function("hasVideoCommit") { id: String -> StopHandoff.hasCommit(id) }
    Function("claimVideoCommit") { id: String -> StopHandoff.claim(id) }
    Function("claimVideoFailure") { id: String -> StopHandoff.claimFailure(id) }
    AsyncFunction("snapshot") { current()?.snapshot()?.let { withEpoch(it) } }.runOnQueue(Queues.MAIN)
    AsyncFunction("start") { mic: Boolean, epoch: Int ->
      if (epoch == sensorEpoch) current()?.begin(mic)
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("continueVideo") { mic: Boolean, epoch: Int, id: String ->
      require(Regex("interview-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}[.]mp4").matches(id))
      if (epoch == sensorEpoch) current()?.begin(mic, id)
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cameraPermissionSheet") { pending: Boolean, epoch: Int ->
      endPermission()
      val active = controller
      if (pending && epoch == sensorEpoch && active?.canKeepMicForCameraPermission() == true) {
        permissionOwner = active.activity()
        permissionOwner?.lifecycle?.addObserver(permissionLifecycle)
      }
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("pauseCamera") { current()?.disableCamera(); Unit }.runOnQueue(Queues.MAIN)
    AsyncFunction("setMicrophone") { on: Boolean, epoch: Int ->
      if (!on || epoch == sensorEpoch) current()?.setMicrophone(on)
      Unit
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stop") { controller?.finishRecording(); Unit }.runOnQueue(Queues.MAIN)
    AsyncFunction("leaveVideoMode") { controller?.leaveVideoMode(); Unit }.runOnQueue(Queues.MAIN)
    AsyncFunction("retrySave") { controller?.retrySave(); Unit }.runOnQueue(Queues.MAIN)
    // Library callers use a validated basename; no filesystem paths or URI grants cross this API.
    Function("smallerVideoProgress") { id: String -> conversion?.takeIf { it.id == id }?.progress ?: 0 }
    Function("cancelSmallerVideo") { id: String -> conversion?.takeIf { it.id == id }?.cancel(); Unit }
    AsyncFunction("createSmallerVideo") { id: String, bits: Double, promise: expo.modules.kotlin.Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null || !enabled() || conversion != null) {
        promise.resolve(mapOf("error" to "unavailable"))
      } else {
        val job = SmallerVideoJob(id, context)
        conversion = job
        job.start(bits) { result -> conversion = null; promise.resolve(result) }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("importVideo") { cacheName: String, label: String ->
      if (!enabled()) return@AsyncFunction null
      val context = appContext.reactContext ?: return@AsyncFunction null
      VideoImport.save(context, cacheName, label)
    }
    AsyncFunction("listVideos") {
      if (!enabled()) return@AsyncFunction emptyList<Map<String, Any>>()
      val context = appContext.reactContext ?: return@AsyncFunction emptyList<Map<String, Any>>()
      InterviewStore(context.filesDir).savedFiles().mapNotNull { file ->
        VideoImport.entry(context, file)
      }
    }
    AsyncFunction("videoPoster") { id: String ->
      if (!enabled()) return@AsyncFunction null
      val files = appContext.reactContext?.filesDir ?: return@AsyncFunction null
      val file = InterviewStore(files).findSaved(id) ?: return@AsyncFunction null
      runCatching {
        MediaMetadataRetriever().use { retriever ->
          retriever.setDataSource(file.absolutePath)
          val image = retriever.getScaledFrameAtTime(500_000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 360, 360)
            ?: return@use null
          try {
            val data = ByteArrayOutputStream()
            if (image.compress(Bitmap.CompressFormat.JPEG, 82, data)) {
              "data:image/jpeg;base64," + Base64.encodeToString(data.toByteArray(), Base64.NO_WRAP)
            } else null
          } finally { image.recycle() }
        }
      }.getOrNull()
    }
    // Resolve a validated, finalized app-private MP4 only. Draft chunks and external paths are never exposed.
    AsyncFunction("savedVideoUri") { id: String ->
      if (!enabled()) return@AsyncFunction null
      val files = appContext.reactContext?.filesDir ?: return@AsyncFunction null
      InterviewStore(files).findSaved(id)?.let { Uri.fromFile(it).toString() }
    }
    AsyncFunction("removeVideo") { id: String ->
      if (!enabled()) return@AsyncFunction false
      val files = appContext.reactContext?.filesDir ?: return@AsyncFunction false
      if (conversion?.id == id) return@AsyncFunction false
      InterviewStore(files).removeSaved(id).also { removed ->
        if (removed) {
          appContext.reactContext?.getSharedPreferences("interview-copy-sizes", 0)?.edit()?.remove(id)?.apply()
          appContext.reactContext?.getSharedPreferences("interview-imports", 0)?.edit()?.remove(id)?.apply()
          StopHandoff.claim(id)
        }
      }
    }
    AsyncFunction("playVideo") { id: String ->
      if (!enabled()) return@AsyncFunction false
      val host = appContext.currentActivity as? ComponentActivity ?: return@AsyncFunction false
      val file = InterviewStore(host.filesDir).findSaved(id) ?: return@AsyncFunction false
      if (host.isFinishing || host.isDestroyed) return@AsyncFunction false
      playback?.close()
      runCatching {
        playback = InterviewPlayback(host, file).also { it.show() }
      }.isSuccess
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("shareVideo") { id: String ->
      if (!enabled()) return@AsyncFunction false
      val host = appContext.currentActivity as? ComponentActivity ?: return@AsyncFunction false
      val file = InterviewStore(host.filesDir).findSaved(id) ?: return@AsyncFunction false
      if (host.isFinishing || host.isDestroyed) return@AsyncFunction false
      try {
        val uri = FileProvider.getUriForFile(host, host.packageName + ".recorder.interview", file)
        val target = Intent(Intent.ACTION_SEND).setType(if (file.extension == "mov") "video/quicktime" else "video/mp4").putExtra(Intent.EXTRA_STREAM, uri)
        target.clipData = ClipData.newRawUri("Local video", uri)
        target.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        host.startActivity(Intent.createChooser(target, "Share this local video"))
        true
      } catch (_: ActivityNotFoundException) { false }
        catch (_: SecurityException) { false }
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersForeground {
      endPermission()
      controller?.onForeground()
    }
    OnActivityEntersBackground {
      playback?.close()
      playback = null
      sensorEpoch++ // Prior gestures expire even across the OS sheet.
      if (permissionOwner == null || controller?.canKeepMicForCameraPermission() != true) {
        controller?.onBackground()
      }
    }
    OnActivityDestroys {
      sensorEpoch++
      dispose()
    }
    OnDestroy {
      // JS teardown can be scheduled off the Android UI thread.
      android.os.Handler(android.os.Looper.getMainLooper()).post { dispose() }
    }

    View(InterviewPreviewView::class) {
      AsyncFunction("openCamera") { view: InterviewPreviewView, epoch: Int ->
        if (epoch == sensorEpoch) current()?.let { active ->
          view.onDetach = { active.detachViewport(view.cameraSurface) }
          active.openCamera(view.cameraSurface)
        }
        Unit
      }
    }
  }
}
