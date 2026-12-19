// Local OCR for disposable JPEGs. Only the parent process receives these lines.
import Foundation
import Vision

guard #available(macOS 11.0, *), CommandLine.arguments.count == 2 else { exit(2) }
let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
var rows = [String: String]()
for url in files where url.pathExtension == "jpg" {
    autoreleasepool {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        do {
            try VNImageRequestHandler(url: url, options: [:]).perform([request])
            let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
            rows[url.lastPathComponent] = lines.joined(separator: " ")
        } catch { return }
    }
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: rows))
