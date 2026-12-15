import AVFoundation
import Foundation

enum SmallerVideoFailure: Error {
  case unavailable, cancelled, notSmaller, encoder
}

// The bridge can poll or cancel while AVFoundation works off the UI thread.
final class SmallerVideoJob {
  private let lock = NSLock()
  private var percent = 0
  private var cancelled = false

  var progress: Int { lock.withLock { percent } }
  func cancel() { lock.withLock { if percent < 100 { cancelled = true } } }
  func update(_ value: Int) throws {
    try lock.withLock {
      if cancelled { throw SmallerVideoFailure.cancelled }
      percent = max(percent, value)
    }
  }

  func checkSize(_ candidate: Int64?, original: Int64) throws {
    // Cancellation can arrive while the writer is finishing the MP4.
    try update(99)
    guard let candidate, candidate > 0 else { throw SmallerVideoFailure.encoder }
    guard candidate < original else { throw SmallerVideoFailure.notSmaller }
  }

  // Only drop repeats of exact video-range NV12 black, never a dark picture.
  // Compare only active pixels. The decoder can leave padding at row ends.
  static func black(_ image: CVPixelBuffer) -> Bool {
    guard CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
          CVPixelBufferGetPlaneCount(image) == 2,
          CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { return false }
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    for plane in 0...1 {
      guard let data = CVPixelBufferGetBaseAddressOfPlane(image, plane) else { return false }
      let stride = CVPixelBufferGetBytesPerRowOfPlane(image, plane)
      let width = CVPixelBufferGetWidthOfPlane(image, plane) * (plane == 0 ? 1 : 2)
      guard stride >= width, width > 0 else { return false }
      let pattern: UInt8 = plane == 0 ? 16 : 128
      guard data.load(as: UInt8.self) == pattern,
            memcmp(data, data.advanced(by: 1), width - 1) == 0 else { return false }
      for y in 1..<CVPixelBufferGetHeightOfPlane(image, plane) {
        if memcmp(data, data.advanced(by: stride * y), width) != 0 { return false }
      }
    }
    return true
  }

  // The shared profile value is also the fallback bitrate multiplier. A quality
  // target lets the encoder spend fewer bytes on low-motion camera intervals.
  static func compressionOptions(_ profile: Double, pixels: Int) throws -> [(AVVideoCodecType, [String: Any])] {
    let quality: Double
    switch profile {
    case 2.5: quality = 0.60
    case 2: quality = 0.50
    case 1.5: quality = 0.43
    default: throw SmallerVideoFailure.unavailable
    }
    let rate = [AVVideoAverageBitRateKey: Int(Double(pixels) * profile)]
    return [(.hevc, [AVVideoQualityKey: quality]), (.hevc, rate), (.h264, rate)]
  }

  static func validateAudio(_ original: CMTimeRange, _ copy: CMTimeRange) throws {
    // Allow container timebase rounding, but never a missing AAC frame.
    guard copy.isValid, copy.duration.seconds > 0,
          abs(copy.start.seconds - original.start.seconds) <= 0.001,
          abs(copy.end.seconds - original.end.seconds) <= 0.001
    else { throw SmallerVideoFailure.encoder }
  }

  func encode(_ source: URL, to destination: URL, bitsPerPixel: Double) async throws {
    let movie = SavedInterview.asset(source)
    let tracks = try await movie.load(.tracks)
    let pictures = tracks.filter { $0.mediaType == .video }
    let sounds = tracks.filter { $0.mediaType == .audio }
    var duration = try await movie.load(.duration)
    guard pictures.count == 1, sounds.count <= 1, duration.isNumeric, duration.seconds > 0
    else { throw SmallerVideoFailure.unavailable }
    // A sparse video track can make the movie duration end before the last
    // AAC packet. Ending the writer there silently trims the sound.
    let audioRange = try await sounds.first?.load(.timeRange)
    if let audioRange {
      guard audioRange.isValid, audioRange.end.isNumeric, audioRange.duration.seconds > 0
      else { throw SmallerVideoFailure.unavailable }
      duration = CMTimeMaximum(duration, audioRange.end)
    }
    let video = pictures[0]
    let (size, transform) = try await video.load(.naturalSize, .preferredTransform)
    let width = Int(size.width), height = Int(size.height)
    guard (1...4096).contains(width), (1...4096).contains(height) else { throw SmallerVideoFailure.unavailable }
    let reader = try AVAssetReader(asset: movie)
    let writer = try AVAssetWriter(outputURL: destination, fileType: .mp4)
    // The default 600 Hz movie clock can move a delayed AAC edit by more
    // than a millisecond. Use the capture clock for the MP4 edit list.
    writer.movieTimeScale = 60_000
    let videoRead = AVAssetReaderTrackOutput(track: video, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    ])
    videoRead.alwaysCopiesSampleData = false
    let videoWrite: AVAssetWriterInput = try {
      for (codec, target) in try Self.compressionOptions(bitsPerPixel, pixels: width * height) {
        var properties = target
        properties[AVVideoAllowFrameReorderingKey] = false
        properties[AVVideoMaxKeyFrameIntervalDurationKey] = 2
        let settings: [String: Any] = [
          AVVideoCodecKey: codec, AVVideoWidthKey: width, AVVideoHeightKey: height,
          AVVideoCompressionPropertiesKey: properties
        ]
        if writer.canApply(outputSettings: settings, forMediaType: .video) {
          return AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        }
      }
      throw SmallerVideoFailure.unavailable
    }()
    videoWrite.transform = transform
    guard reader.canAdd(videoRead), writer.canAdd(videoWrite) else { throw SmallerVideoFailure.unavailable }
    reader.add(videoRead)
    writer.add(videoWrite)

    // Copy the compressed AAC samples and their timing, including a delayed first sample.
    var sound: (AVAssetReaderTrackOutput, AVAssetWriterInput)?
    if let track = sounds.first {
      guard let description = try await track.load(.formatDescriptions).first,
            CMFormatDescriptionGetMediaSubType(description) == kAudioFormatMPEG4AAC
      else { throw SmallerVideoFailure.unavailable }
      let input = AVAssetWriterInput(mediaType: .audio, outputSettings: nil, sourceFormatHint: description)
      let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
      guard writer.canAdd(input), reader.canAdd(output) else { throw SmallerVideoFailure.unavailable }
      writer.add(input)
      reader.add(output)
      sound = (output, input)
    }
    defer {
      if reader.status == .reading { reader.cancelReading() }
      if writer.status == .writing { writer.cancelWriting() }
    }
    guard reader.startReading(), writer.startWriting() else { throw SmallerVideoFailure.encoder }
    writer.startSession(atSourceTime: .zero)
    var videoDone = false, wroteVideo = false, wroteAudio = false
    var lastBlack = -Double.infinity
    var lastSkipped: CMSampleBuffer?
    while !videoDone || sound != nil {
      try update(0)
      guard writer.status == .writing, reader.status != .failed else { throw SmallerVideoFailure.encoder }
      var advanced = false
      if !videoDone && videoWrite.isReadyForMoreMediaData {
        advanced = true
        try autoreleasepool {
          guard let frame = videoRead.copyNextSampleBuffer() else {
            if let lastSkipped, !videoWrite.append(lastSkipped) { throw SmallerVideoFailure.encoder }
            videoWrite.markAsFinished()
            videoDone = true
            return
          }
          let t = CMSampleBufferGetPresentationTimeStamp(frame).seconds
          guard t.isFinite, let pixels = CMSampleBufferGetImageBuffer(frame) else { throw SmallerVideoFailure.encoder }
          try update(min(99, Int(100 * t / duration.seconds)))
          if Self.black(pixels) {
            if t - lastBlack < 1 { lastSkipped = frame; return }
            lastBlack = t
          } else { lastBlack = -.infinity }
          lastSkipped = nil
          guard videoWrite.append(frame) else { throw SmallerVideoFailure.encoder }
          wroteVideo = true
        }
      }
      if let (output, input) = sound, input.isReadyForMoreMediaData {
        advanced = true
        try autoreleasepool {
          if let sample = output.copyNextSampleBuffer() {
            guard input.append(sample) else { throw SmallerVideoFailure.encoder }
            wroteAudio = true
          } else {
            input.markAsFinished()
            sound = nil
          }
        }
      }
      if !advanced { try await Task.sleep(nanoseconds: 1_000_000) }
    }
    guard reader.status == .completed, wroteVideo, wroteAudio || sounds.isEmpty else { throw SmallerVideoFailure.encoder }
    writer.endSession(atSourceTime: duration)
    await writer.finishWriting()
    guard writer.status == .completed else { throw SmallerVideoFailure.encoder }
    let result = SavedInterview.asset(destination)
    let (length, outputTracks) = try await result.load(.duration, .tracks)
    guard abs(length.seconds - duration.seconds) < 0.05,
          let outputVideo = outputTracks.first(where: { $0.mediaType == .video }),
          try await outputVideo.load(.naturalSize) == size,
          outputTracks.filter({ $0.mediaType == .audio }).count == sounds.count
    else { throw SmallerVideoFailure.encoder }
    if let audioRange, let outputAudio = outputTracks.first(where: { $0.mediaType == .audio }) {
      try Self.validateAudio(audioRange, try await outputAudio.load(.timeRange))
    }
  }
}
