package co.innosage.recorderinterview

import android.content.Context
import android.graphics.Color
import android.widget.FrameLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

class InterviewPreviewView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  internal val cameraSurface = FrameLayout(context).apply { setBackgroundColor(Color.BLACK) }
  internal var onDetach: (() -> Unit)? = null

  init {
    setBackgroundColor(Color.BLACK)
    addView(cameraSurface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onDetachedFromWindow() {
    onDetach?.invoke()
    onDetach = null
    super.onDetachedFromWindow()
  }
}
