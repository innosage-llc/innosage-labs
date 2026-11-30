package co.innosage.recordervoice

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RecorderVoiceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RecorderVoice")
    Constant("available") { false }
  }
}
