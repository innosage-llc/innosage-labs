import AVFoundation
import Foundation

// Decode the actual encoded track. Do not substitute silence for holes in
// packet timestamps, since some independent players ignore empty MP4 edits.
@main enum JoinedAudio {
  static func main() async throws {
    let args = CommandLine.arguments
    let order = Array(args[2])
    let movie = URL(fileURLWithPath: args[1])
    let fs = FileManager.default
    if args.count == 4 {
      let home = URL(fileURLWithPath: args[3]).resolvingSymlinksInPath()
      let documents = try fs.url(for: .documentDirectory, in: .userDomainMask,
                                 appropriateFor: nil, create: false).resolvingSymlinksInPath()
      let support = try fs.url(for: .applicationSupportDirectory, in: .userDomainMask,
                               appropriateFor: nil, create: false).resolvingSymlinksInPath()
      guard documents.path.hasPrefix(home.path + "/"), support.path.hasPrefix(home.path + "/")
      else { throw JoinedRecording.Failure.output }
      let sources = support.appendingPathComponent("RecorderInterviews/Saved")
      let inputs = order.map { sources.appendingPathComponent(String($0) + ".mp4").absoluteString }
      let lengths = try await JoinedRecording.render(inputs, to: movie.absoluteString, video: true)
      guard lengths == order.map({ $0 == "b" ? 1000 : 2000 }) else { throw JoinedRecording.Failure.source }
    }
    let asset = AVURLAsset(url: movie)
    let reader = try AVAssetReader(asset: asset)
    guard let track = try await asset.loadTracks(withMediaType: .audio).first else { throw JoinedRecording.Failure.source }
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false
    ])
    reader.add(output)
    guard reader.startReading() else { throw JoinedRecording.Failure.output }
    var pcm = [Int16]()
    var rate = 0
    while let sample = output.copyNextSampleBuffer() {
      guard let data = CMSampleBufferGetDataBuffer(sample),
            let description = CMSampleBufferGetFormatDescription(sample),
            let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee
      else { throw JoinedRecording.Failure.output }
      let channels = Int(format.mChannelsPerFrame)
      rate = Int(format.mSampleRate)
      let size = CMBlockBufferGetDataLength(data)
      var block = [Int16](repeating: 0, count: size / 2)
      let result = block.withUnsafeMutableBytes { bytes in
        CMBlockBufferCopyDataBytes(data, atOffset: 0, dataLength: size, destination: bytes.baseAddress!)
      }
      guard result == kCMBlockBufferNoErr, channels > 0, rate > 0 else { throw JoinedRecording.Failure.output }
      for i in stride(from: 0, to: block.count, by: channels) { pcm.append(block[i]) }
    }
    guard reader.status == .completed, rate > 0 else { throw JoinedRecording.Failure.output }
    var at = 0
    for color in order {
      let hz = color == "b" ? 0 : color == "r" ? 513 : 917
      let end = at + (color == "b" ? 1 : 2)
      for second in [Double(at) + 0.18, Double(at + end) / 2, Double(end) - 0.18] {
        let start = Int((second - 0.08) * Double(rate))
        let stop = Int((second + 0.08) * Double(rate))
        guard pcm.count >= stop else { throw JoinedRecording.Failure.output }
        let window = pcm[start..<stop]
        let peak = window.map { abs(Int($0)) }.max() ?? 0
        let rising = zip(window, window.dropFirst()).filter { $0 < 0 && $1 >= 0 }.count
        let measured = peak < 100 ? 0 : Int((Double(rising) / 0.16).rounded())
        print(color, second, measured, "Hz")
        guard abs(measured - hz) <= 16 else { throw JoinedRecording.Failure.output }
      }
      at = end
    }
    guard abs(Double(pcm.count) / Double(rate) - Double(at)) < 0.12 else { throw JoinedRecording.Failure.output }
  }
}
