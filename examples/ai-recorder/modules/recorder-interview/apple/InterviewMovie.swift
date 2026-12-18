import AVFoundation

enum InterviewFailure: Error {
  case encoder, storage, camera, microphone, interrupted
}

// Confined to the capture queue. Both tracks use monotonic host time, including
// intervals when there is no sensor delivering buffers.
final class InterviewMovie {
  static let rate = 48_000
  static let width = 1280
  static let height = 720
  let file: URL
  private let writer: AVAssetWriter
  private let video: AVAssetWriterInput
  private let audio: AVAssetWriterInput?
  private let pixels: AVAssetWriterInputPixelBufferAdaptor
  private let pcm: CMAudioFormatDescription
  private let black: CVPixelBuffer
  private var audioCursor = 0
  private var videoCursor = -1.0
  private var pendingBlack: Double?
  private(set) var failed = false
  private(set) var receivedAudio = false
  private(set) var receivedPicture = false

  private let startedBlack: Bool

  init(file: URL, transform: CGAffineTransform, allowAudio: Bool, startedBlack: Bool = false) throws {
    self.startedBlack = startedBlack
    self.file = file
    let writer = try AVAssetWriter(outputURL: file, fileType: .mp4)
    self.writer = writer
    writer.directoryForTemporaryFiles = file.deletingLastPathComponent()
    let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.h264,
      AVVideoWidthKey: Self.width, AVVideoHeightKey: Self.height,
      AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: 3_500_000,
        AVVideoMaxKeyFrameIntervalKey: 30,
        AVVideoAllowFrameReorderingKey: false
      ]
    ])
    self.video = video
    video.expectsMediaDataInRealTime = true
    video.transform = transform
    pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
      kCVPixelBufferWidthKey as String: Self.width, kCVPixelBufferHeightKey as String: Self.height
    ])
    guard writer.canAdd(video) else { throw InterviewFailure.encoder }
    writer.add(video)
    if allowAudio {
      let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: Self.rate,
        AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 96_000
      ])
      input.expectsMediaDataInRealTime = true
      guard writer.canAdd(input) else { throw InterviewFailure.encoder }
      writer.add(input)
      audio = input
    } else {
      audio = nil
    }
    guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(Self.rate),
                                     channels: 1, interleaved: true) else { throw InterviewFailure.encoder }
    pcm = format.formatDescription
    var buf: CVPixelBuffer?
    guard CVPixelBufferCreate(nil, Self.width, Self.height, kCVPixelFormatType_32BGRA,
                              nil, &buf) == kCVReturnSuccess, let buf else { throw InterviewFailure.encoder }
    CVPixelBufferLockBaseAddress(buf, [])
    memset(CVPixelBufferGetBaseAddress(buf)!, 0, CVPixelBufferGetDataSize(buf))
    CVPixelBufferUnlockBaseAddress(buf, [])
    black = buf
    guard writer.startWriting() else { throw InterviewFailure.encoder }
    writer.startSession(atSourceTime: .zero)
    if startedBlack { blackout(at: 0) }
  }

  private func time(_ seconds: Double) -> CMTime {
    CMTime(seconds: seconds, preferredTimescale: 60_000)
  }

  private func append(_ buffer: CVPixelBuffer, at seconds: Double) -> Bool {
    guard seconds >= 0, seconds > videoCursor, !failed else { return false }
    guard writer.status == .writing else { failed = true; return false }
    guard video.isReadyForMoreMediaData else { return false }
    let pts = time(seconds)
    guard pts.seconds > videoCursor else { return false }
    guard pixels.append(buffer, withPresentationTime: pts) else { failed = true; return false }
    videoCursor = pts.seconds
    return true
  }

  func picture(_ buffer: CVPixelBuffer, at seconds: Double) {
    guard CVPixelBufferGetWidth(buffer) == Self.width, CVPixelBufferGetHeight(buffer) == Self.height else {
      failed = true
      return
    }
    if let pendingBlack { blackout(at: pendingBlack) }
    guard pendingBlack == nil else { return }
    if append(buffer, at: seconds) { receivedPicture = true }
  }

  // Retain the *first* boundary under encoder backpressure. Never let the last
  // real picture span a privacy pause or a delayed camera restart.
  func blackout(at seconds: Double) {
    let start = pendingBlack ?? max(videoCursor + 1.0 / 60_000, seconds)
    pendingBlack = append(black, at: start) ? nil : start
  }

  private func writeSamples(_ count: Int, data: UnsafeRawPointer?) -> Bool {
    guard let audio, count > 0, !failed else { return false }
    guard writer.status == .writing else { failed = true; return false }
    guard audio.isReadyForMoreMediaData else { return false }
    let bytes = count * MemoryLayout<Int16>.stride
    var block: CMBlockBuffer?
    guard CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: bytes,
      blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: bytes,
      flags: 0, blockBufferOut: &block) == noErr, let block else { failed = true; return false }
    let status: OSStatus
    if let data {
      status = CMBlockBufferReplaceDataBytes(with: data, blockBuffer: block, offsetIntoDestination: 0, dataLength: bytes)
    } else {
      status = CMBlockBufferFillDataBytes(with: 0, blockBuffer: block, offsetIntoDestination: 0, dataLength: bytes)
    }
    var sample: CMSampleBuffer?
    let pts = CMTime(value: Int64(audioCursor), timescale: CMTimeScale(Self.rate))
    guard status == noErr, CMAudioSampleBufferCreateReadyWithPacketDescriptions(
      allocator: nil, dataBuffer: block, formatDescription: pcm, sampleCount: count,
      presentationTimeStamp: pts, packetDescriptions: nil, sampleBufferOut: &sample
    ) == noErr, let sample, audio.append(sample) else { failed = true; return false }
    audioCursor += count
    return true
  }

  @discardableResult
  func silence(until seconds: Double) -> Bool {
    guard audio != nil else { return true }
    let end = Int((seconds * Double(Self.rate)).rounded())
    while audioCursor < end {
      if !writeSamples(min(end - audioCursor, 4096), data: nil) { return false }
    }
    return true
  }

  func sound(_ samples: [Int16], at seconds: Double) {
    guard audio != nil, silence(until: seconds) else { return }
    let skip = max(0, audioCursor - Int((seconds * Double(Self.rate)).rounded()))
    guard skip < samples.count else { return }
    let ok = samples.withUnsafeBufferPointer { buffer in
      writeSamples(samples.count - skip, data: buffer.baseAddress?.advanced(by: skip))
    }
    if ok { receivedAudio = true }
  }

  func finish(at seconds: Double, on queue: DispatchQueue, completion: @escaping (Bool) -> Void) {
    let end = max(0.1, seconds, videoCursor + 0.001)
    flush(end: end, queue: queue, tries: 0, completion: completion)
  }

  private func flush(end: Double, queue: DispatchQueue, tries: Int, completion: @escaping (Bool) -> Void) {
    if let pendingBlack { blackout(at: pendingBlack) }
    let drained = silence(until: end)
    guard !failed, writer.status == .writing, tries < 500,
          receivedPicture || (startedBlack && receivedAudio) else {
      if writer.status == .writing { writer.cancelWriting() }
      completion(false)
      return
    }
    if !drained || pendingBlack != nil {
      queue.asyncAfter(deadline: .now() + .milliseconds(10)) {
        self.flush(end: end, queue: queue, tries: tries + 1, completion: completion)
      }
      return
    }
    writer.endSession(atSourceTime: time(max(end, videoCursor + 0.001)))
    video.markAsFinished()
    audio?.markAsFinished()
    writer.finishWriting { [self] in
      queue.async { completion(self.writer.status == .completed) }
    }
  }
}
