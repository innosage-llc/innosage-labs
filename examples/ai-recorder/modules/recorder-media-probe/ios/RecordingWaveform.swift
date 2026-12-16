import AVFoundation

enum RecordingWaveform {
  static func peaks(_ uri: String, bins: Int) throws -> [Double] {
    guard (1...128).contains(bins),
          let url = URL(string: uri), url.isFileURL,
          let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
    else { return [] }

    let source = url.resolvingSymlinksInPath()
    let recordings = documents.appendingPathComponent("recordings").resolvingSymlinksInPath()
    guard source.deletingLastPathComponent().path == recordings.path else { return [] }

    let file = try AVAudioFile(forReading: source, commonFormat: .pcmFormatFloat32, interleaved: false)
    let total = Double(file.length)
    let format = file.processingFormat
    guard total > 0, (1...32).contains(format.channelCount),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 8192),
          let channels = buffer.floatChannelData
    else { return [] }

    var peaks = Array(repeating: 0.0, count: bins)
    var offset = 0.0
    while file.framePosition < file.length {
      try file.read(into: buffer)
      if buffer.frameLength == 0 { break }
      for frame in 0..<Int(buffer.frameLength) {
        let index = min(bins - 1, Int((offset + Double(frame)) / total * Double(bins)))
        for channel in 0..<Int(format.channelCount) {
          let sample = Double(channels[channel][frame])
          if sample.isFinite { peaks[index] = max(peaks[index], min(1, abs(sample))) }
        }
      }
      offset += Double(buffer.frameLength)
    }
    return offset > 0 ? peaks : []
  }
}
