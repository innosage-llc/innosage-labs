package co.innosage.recorderinterview

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RecorderInterviewModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RecorderInterview")
    Constant("enabled") { false }
  }
}
