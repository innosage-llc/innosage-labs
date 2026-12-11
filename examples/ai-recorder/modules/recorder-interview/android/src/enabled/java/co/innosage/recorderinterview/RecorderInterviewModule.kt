package co.innosage.recorderinterview

import android.os.Build
import androidx.activity.ComponentActivity
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

@OptIn(UnstableApi::class)
class RecorderInterviewModule : Module() {
  private var controller: InterviewCaptureController? = null
  private var sensorEpoch = 0

  private fun withEpoch(state: Map<String, Any>) = state + ("sensorEpoch" to sensorEpoch)

  private fun enabled() = Build.VERSION.SDK_INT >= 29 &&
    appContext.reactContext?.packageName == "co.innosage.labs.airecorder.cameraverify"

  private fun current(): InterviewCaptureController? {
    if (!enabled()) return null
    val activity = appContext.currentActivity as? ComponentActivity ?: return null
    val existing = controller
    if (existing?.activity() == activity) return existing
    existing?.dispose()
    return InterviewCaptureController(activity) { state -> sendEvent("captureChanged", withEpoch(state)) }
      .also { controller = it }
  }

  private fun dispose() {
    controller?.dispose()
    controller = null
  }

  override fun definition() = ModuleDefinition {
    Name("RecorderInterview")
    Events("captureChanged")
    Constant("enabled") { enabled() }

    AsyncFunction("snapshot") { current()?.snapshot()?.let { withEpoch(it) } }.runOnQueue(Queues.MAIN)
    AsyncFunction("start") { mic: Boolean, epoch: Int ->
      if (epoch == sensorEpoch) current()?.begin(mic)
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
    AsyncFunction("handoff") { share: Boolean -> current()?.handoff(share); Unit }.runOnQueue(Queues.MAIN)

    OnActivityEntersForeground { controller?.onForeground() }
    OnActivityEntersBackground {
      sensorEpoch++
      controller?.onBackground()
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
