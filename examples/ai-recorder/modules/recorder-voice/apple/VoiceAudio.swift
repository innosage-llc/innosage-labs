#if RECORDER_CAMPLUS
import AVFoundation
import CryptoKit
import SherpaOnnxC

enum VoiceError: Error, LocalizedError {
  case invalid, insufficient, unavailable
  var errorDescription: String? {
    switch self {
    case .invalid: return "The selected voice clip or profile is invalid."
    case .insufficient: return "Choose a clear 2–30 second single-speaker clip."
    case .unavailable: return "The saved audio or local profile store is unavailable."
    }
  }
}
func checkVoice(_ condition: Bool) throws { if !condition { throw VoiceError.invalid } }
func conforms(_ value: String, _ pattern: String) -> Bool {
  value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
}
let digestPattern = #"^[a-f0-9]{64}$"#
struct VoiceWindow: Decodable {
  let speaker: String
  let startMs: Int
  let endMs: Int
  func validate() throws {
    try checkVoice(conforms(speaker, #"^SPEAKER_0[1-8]$"#) && startMs >= 0 && startMs < endMs && endMs <= 14_400_000 && (2000...5000).contains(endMs - startMs))
  }
}

enum VoiceAudio {
  static let modelHash = "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25"
  static let fm = FileManager.default
  static let cache = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0]
  static let recordings = fm.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("recordings")
  static let takes = cache.appendingPathComponent("ExpoAudio")
  static let previews = cache.appendingPathComponent("RecorderVoicePreviews")
  static let takePattern = #"^Enrollment-[a-fA-F0-9-]{36}\.m4a$"#
  static func clean() {
    for url in (try? fm.contentsOfDirectory(at: takes, includingPropertiesForKeys: nil)) ?? [] where conforms(url.lastPathComponent, takePattern) {
      try? fm.removeItem(at: url)
    }
    try? fm.removeItem(at: previews)
  }
  static func source(_ uri: String, allowTake: Bool = false) throws -> URL {
    guard let url = URL(string: uri), url.isFileURL, (url.host ?? "").isEmpty, url.query == nil, url.fragment == nil else { throw VoiceError.invalid }
    let file = url.resolvingSymlinksInPath().standardizedFileURL
    let parent = file.deletingLastPathComponent().path
    let library = parent == recordings.resolvingSymlinksInPath().standardizedFileURL.path &&
      conforms(file.lastPathComponent, #"^(Recording|Import)-[0-9]+-(recording-)?[a-fA-F0-9-]{36}\.m4a$"#)
    let stem = file.deletingPathExtension().lastPathComponent
    let derivatives = recordings.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent("recorder-interview-audio")
    let cameraAudio = Bundle.main.object(forInfoDictionaryKey: "RecorderInternalTestFlight") as? Bool == true &&
      parent == derivatives.standardizedFileURL.path && file.pathExtension == "m4a" &&
      UUID(uuidString: stem)?.uuidString == stem && url.lastPathComponent == file.lastPathComponent &&
      url.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path == parent
    let take = parent == takes.resolvingSymlinksInPath().standardizedFileURL.path && conforms(file.lastPathComponent, takePattern)
    let attrs = try file.resourceValues(forKeys: [.isRegularFileKey,.fileSizeKey])
    try checkVoice((library || cameraAudio || (allowTake && take)) && attrs.isRegularFile == true && (1...(allowTake ? 16777216 : 536870912)).contains(attrs.fileSize ?? 0))
    return file
  }
  static func verified(_ uri: String, _ hash: String) throws -> AVAudioFile {
    try checkVoice(conforms(hash, digestPattern))
    let url = try source(uri)
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    var sha = SHA256()
    while let data = try handle.read(upToCount: 131072), !data.isEmpty { sha.update(data: data) }
    try checkVoice(sha.finalize().map { String(format: "%02x", $0) }.joined() == hash)
    return try AVAudioFile(forReading: url)
  }
  static func pcm(_ file: AVAudioFile, _ window: VoiceWindow?) throws -> ([Float],Int32) {
    let fmt = file.processingFormat, hz = fmt.sampleRate
    try checkVoice(hz >= 8000 && hz <= 96000 && fmt.channelCount > 0 && fmt.channelCount <= 8)
    let first: Int64, end: Int64
    if let w = window {
      try w.validate()
      first = Int64(ceil(Double(w.startMs) * hz / 1000)); end = Int64(ceil(Double(w.endMs) * hz / 1000))
      try checkVoice(end <= file.length)
    } else {
      first = 0; end = file.length
      try checkVoice((2...30).contains(Double(end) / hz))
    }
    file.framePosition = first
    guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(end - first)) else { throw VoiceError.invalid }
    try file.read(into: buf, frameCount: buf.frameCapacity)
    guard buf.frameLength == buf.frameCapacity, let channels = buf.floatChannelData else { throw VoiceError.invalid }
    let n = Int(fmt.channelCount)
    var mono = [Float](repeating: 0, count: Int(buf.frameLength))
    for ch in 0..<n { for i in mono.indices { mono[i] += channels[ch][i] / Float(n) } }
    return (mono,Int32(hz))
  }
  static func preview(_ file: AVAudioFile, _ window: VoiceWindow) throws -> String {
    let (samples,hz) = try pcm(file,window)
    try fm.createDirectory(at: previews, withIntermediateDirectories: true)
    let url = previews.appendingPathComponent(UUID().uuidString + ".wav")
    guard let fmt = AVAudioFormat(standardFormatWithSampleRate: Double(hz), channels: 1),
          let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: UInt32(samples.count)) else { throw VoiceError.invalid }
    buf.frameLength = buf.frameCapacity
    buf.floatChannelData![0].update(from: samples, count: samples.count)
    let out = try AVAudioFile(forWriting: url, settings: fmt.settings)
    try out.write(from: buf)
    return url.absoluteString
  }
}

final class VoiceExtractor {
  private let model: OpaquePointer
  init() throws {
    guard let path = Bundle.main.path(forResource: "campplus", ofType: "onnx") else { throw VoiceError.unavailable }
    let ptr = path.withCString { pathPtr in "cpu".withCString { provider in
      var config = SherpaOnnxSpeakerEmbeddingExtractorConfig(model: pathPtr, num_threads: 1, debug: 0, provider: provider)
      return SherpaOnnxCreateSpeakerEmbeddingExtractor(&config)
    } }
    guard let ptr else { throw VoiceError.unavailable }
    model = ptr
  }
  deinit { SherpaOnnxDestroySpeakerEmbeddingExtractor(model) }
  func extract(_ file: AVAudioFile, _ window: VoiceWindow? = nil) throws -> [Float] {
    let (samples,hz) = try VoiceAudio.pcm(file,window)
    let energy = samples.reduce(0.0) { $0 + Double($1) * Double($1) }
    guard energy / Double(samples.count) > 0.000001 else { throw VoiceError.insufficient }
    guard let stream = SherpaOnnxSpeakerEmbeddingExtractorCreateStream(model) else { throw VoiceError.unavailable }
    defer { SherpaOnnxDestroyOnlineStream(stream) }
    SherpaOnnxOnlineStreamAcceptWaveform(stream, hz, samples, Int32(samples.count))
    SherpaOnnxOnlineStreamInputFinished(stream)
    guard SherpaOnnxSpeakerEmbeddingExtractorIsReady(model,stream) != 0 else { throw VoiceError.insufficient }
    guard SherpaOnnxSpeakerEmbeddingExtractorDim(model) == 192,
          let vector = SherpaOnnxSpeakerEmbeddingExtractorComputeEmbedding(model,stream) else { throw VoiceError.unavailable }
    defer { SherpaOnnxSpeakerEmbeddingExtractorDestroyEmbedding(vector) }
    return Array(UnsafeBufferPointer(start: vector,count: 192))
  }
}
#endif
