import AVFoundation
import Darwin
import ExpoModulesCore

public class RecorderMediaProbeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RecorderMediaProbe")
    AsyncFunction("promoteImport") { (id: String) in
      guard id.range(of: #"^Import-[0-9]+-[a-f0-9-]+\.m4a$"#, options: .regularExpression) != nil,
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
      else { throw CocoaError(.fileWriteInvalidFileName) }
      let library = docs.appendingPathComponent("recordings", isDirectory: true)
      let source = library.appendingPathComponent(id + ".pending")
      let destination = library.appendingPathComponent(id)
      guard renamex_np(source.path, destination.path, UInt32(RENAME_EXCL)) == 0
      else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
    }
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
