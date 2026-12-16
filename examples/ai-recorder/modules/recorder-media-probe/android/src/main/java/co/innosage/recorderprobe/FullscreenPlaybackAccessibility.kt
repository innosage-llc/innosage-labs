package co.innosage.recorderprobe

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.view.View

internal class FullscreenPlaybackAccessibility : Application.ActivityLifecycleCallbacks {
  override fun onActivityResumed(activity: Activity) {
    if (activity.javaClass.name != "expo.modules.video.FullscreenPlayerActivity") return

    // Expo Video gives this Media3 button the exit icon and behavior when the
    // fullscreen activity opens. Use Media3's matching localized description.
    val resources = activity.resources
    val button = resources.getIdentifier("exo_fullscreen", "id", activity.packageName)
    val description = resources.getIdentifier("exo_controls_fullscreen_exit_description", "string", activity.packageName)
    if (button != 0 && description != 0) {
      activity.findViewById<View>(button)?.contentDescription = resources.getText(description)
    }
  }

  override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
  override fun onActivityStarted(activity: Activity) = Unit
  override fun onActivityPaused(activity: Activity) = Unit
  override fun onActivityStopped(activity: Activity) = Unit
  override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
  override fun onActivityDestroyed(activity: Activity) = Unit
}
