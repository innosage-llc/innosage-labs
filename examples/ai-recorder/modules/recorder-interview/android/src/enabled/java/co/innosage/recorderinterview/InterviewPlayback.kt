package co.innosage.recorderinterview

import android.app.Dialog
import android.graphics.Color
import android.net.Uri
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.MediaController
import android.widget.Toast
import android.widget.VideoView
import androidx.activity.ComponentActivity
import java.io.File

/** An explicitly selected video never leaves the app during playback. */
internal class InterviewPlayback(private val host: ComponentActivity, private val file: File) {
  private val dialog = Dialog(host, android.R.style.Theme_DeviceDefault_NoActionBar)
  private val player = VideoView(host)
  private val controller = MediaController(host)
  private fun dp(value: Int) = (value * host.resources.displayMetrics.density).toInt()

  fun show() {
    val frame = FrameLayout(host).apply { setBackgroundColor(Color.BLACK) }
    frame.addView(player, FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER))
    frame.addView(Button(host).apply {
      text = "Close video"
      setOnClickListener { dialog.dismiss() }
    }, FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT, dp(52), Gravity.TOP or Gravity.START).apply {
        topMargin = dp(12)
        marginStart = dp(12)
    })
    dialog.setContentView(frame)
    dialog.setOnDismissListener {
      controller.hide()
      player.stopPlayback()
    }
    player.setMediaController(controller)
    controller.setAnchorView(player)
    player.setOnPreparedListener {
      if (dialog.isShowing) {
        player.start()
        controller.show()
      }
    }
    player.setOnErrorListener { _, _, _ ->
      close()
      Toast.makeText(host, "Could not play this local MP4.", Toast.LENGTH_SHORT).show()
      true
    }
    dialog.show()
    player.setVideoURI(Uri.fromFile(file))
  }

  fun close() {
    if (dialog.isShowing) dialog.dismiss()
  }
}
