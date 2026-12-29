import UIKit
import AVFoundation
import ExpoModulesCore

public class RecorderMediaProbeModule: Module {
  // The picker serializes through disposal. Cancellation is scoped to that
  // operation's unique pending URI, including a cancel before native dispatch.
  private let editLock = NSLock()
  private var cancelledEdit: String?

  public func definition() -> ModuleDefinition {
    Name("RecorderMediaProbe")
    AsyncFunction("joinRecording") { (inputs: [String], output: String, video: Bool) async throws -> [Double] in
      try await JoinedRecording.render(inputs, to: output, video: video)
    }
    AsyncFunction("meetingFrame") { (uri: String, ms: Int) -> String in
      try MeetingFiles.frame(uri, ms)
    }
    AsyncFunction("copyInstructions") { (text: String) in
      MainActor.assumeIsolated { UIPasteboard.general.string = text }
    }.runOnQueue(.main)
    AsyncFunction("sendFiles") { (uris: [String], save: Bool, _: String?) in
      try MainActor.assumeIsolated {
        try MeetingFiles.present(uris, save: save, from: self.appContext?.utilities?.currentViewController())
      }
    }.runOnQueue(.main)
    Function("cancelEditedAudio") { (target: String) in
      self.editLock.withLock { self.cancelledEdit = target }
    }
    AsyncFunction("renderEditedAudio") { (source: String, target: String, start: Double, end: Double) async -> [String: Any] in
      guard let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
      else { return ["error": "storage"] }
      do {
        let bytes = try await EditedMovie.render(source, target: target, cache: cache, start: start, end: end) {
          try Task.checkCancellation()
          if self.editLock.withLock({ self.cancelledEdit == target }) { throw CancellationError() }
        }
        return ["bytes": bytes]
      } catch let failure as EditedMovie.Failure {
        return ["error": failure.rawValue]
      } catch {
        return ["error": "timeline"]
      }
    }
    AsyncFunction("waveformPeaks") { (uri: String, bins: Int) -> [Double] in
      try RecordingWaveform.peaks(uri, bins: bins)
    }.runOnQueue(.global(qos: .utility))
    AsyncFunction("decodedSamples") { (uri: String) -> Int in
      guard let url = URL(string: uri), url.isFileURL,
            let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
            url.resolvingSymlinksInPath().path.hasPrefix(caches.resolvingSymlinksInPath().path + "/")
      else { return 0 }
      do {
        let file = try AVAudioFile(forReading: url)
        let format = file.processingFormat
        guard format.channelCount > 0, format.channelCount <= 32,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024)
        else { return 0 }
        try file.read(into: buffer, frameCount: 1024)
        return Int(buffer.frameLength)
      } catch { return 0 }
    }
  }
}
