import AVFoundation
import Foundation

// The Library never hands a growing media file to the player. Each generation
// is rendered from the immutable takes and published only after validation.
enum JoinedRecording {
  enum Failure: Error { case source, output }

  // A gap in a composition track can be exported as an empty MP4 edit.
  // Some players concatenate the AAC packets and play the next voice early.
  // Mix against actual silent PCM for the whole movie, including both ends.
  private static func continuousAudio(_ composition: AVMutableComposition, duration: CMTime,
                                      voice: AVCompositionTrack?, file: URL) async throws -> AVAudioMix {
    guard let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 96000),
          let samples = buffer.floatChannelData?[0],
          let bed = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
    else { throw Failure.output }
    buffer.frameLength = buffer.frameCapacity
    samples.update(repeating: 0, count: Int(buffer.frameLength))
    do {
      let silence = try AVAudioFile(forWriting: file, settings: format.settings)
      try silence.write(from: buffer)
    }
    let asset = AVURLAsset(url: file)
    guard let track = try await asset.loadTracks(withMediaType: .audio).first else { throw Failure.output }
    let block = try await track.load(.timeRange)
    guard block.duration.isNumeric, block.duration.seconds > 0 else { throw Failure.output }
    var at = CMTime.zero
    while at < duration {
      let length = CMTimeMinimum(block.duration, duration - at)
      try bed.insertTimeRange(CMTimeRange(start: block.start, duration: length), of: track, at: at)
      at = at + length
    }
    let mix = AVMutableAudioMix()
    mix.inputParameters = [bed, voice].compactMap { track in
      guard let track else { return nil }
      let parameters = AVMutableAudioMixInputParameters(track: track)
      parameters.setVolume(1, at: .zero)
      return parameters
    }
    return mix
  }

  static func render(_ inputs: [String], to destination: String, video: Bool) async throws -> [Double] {
    let manager = FileManager.default
    let documents = try manager.url(for: .documentDirectory, in: .userDomainMask,
                                    appropriateFor: nil, create: false).resolvingSymlinksInPath()
    let support = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                  appropriateFor: nil, create: false).resolvingSymlinksInPath()
    let directory = video ? support.appendingPathComponent("RecorderInterviews/Saved")
                          : documents.appendingPathComponent("recordings")
    guard inputs.count >= 2, let target = URL(string: destination), target.isFileURL,
          target.deletingLastPathComponent().resolvingSymlinksInPath().path == documents.appendingPathComponent("recorder-joins").path,
          target.pathExtension == (video ? "mp4" : "m4a"), !manager.fileExists(atPath: target.path)
    else { throw Failure.output }
    let composition = AVMutableComposition()
    var audio: AVMutableCompositionTrack?
    var image: AVMutableCompositionTrack?
    var cursor = CMTime.zero
    var lengths = [Double]()
    var instructions = [AVMutableVideoCompositionInstruction]()
    var canvas = CGSize.zero
    for value in inputs {
      guard let url = URL(string: value), url.isFileURL,
            url.resolvingSymlinksInPath().deletingLastPathComponent().path == directory.path
      else { throw Failure.source }
      let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
      let duration = try await asset.load(.duration)
      guard duration.isNumeric, duration.seconds > 0 else { throw Failure.source }
      let span = CMTimeRange(start: .zero, duration: duration)
      if let sound = try await asset.loadTracks(withMediaType: .audio).first {
        if audio == nil { audio = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) }
        guard let audio else { throw Failure.output }
        let range = span.intersection(try await sound.load(.timeRange))
        guard range.duration.seconds > 0 else { throw Failure.source }
        try audio.insertTimeRange(range, of: sound, at: cursor + range.start)
      } else if !video { throw Failure.source }
      if video {
        guard let source = try await asset.loadTracks(withMediaType: .video).first else { throw Failure.source }
        if image == nil { image = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) }
        guard let image else { throw Failure.output }
        let range = span.intersection(try await source.load(.timeRange))
        try image.insertTimeRange(range, of: source, at: cursor + range.start)
        let transform = try await source.load(.preferredTransform)
        let bounds = CGRect(origin: .zero, size: try await source.load(.naturalSize)).applying(transform)
        guard bounds.width > 0, bounds.height > 0 else { throw Failure.source }
        if canvas == .zero { canvas = bounds.size }
        let scale = min(canvas.width / bounds.width, canvas.height / bounds.height)
        let placement = transform.concatenating(CGAffineTransform(translationX: -bounds.minX, y: -bounds.minY))
          .concatenating(CGAffineTransform(scaleX: scale, y: scale))
          .concatenating(CGAffineTransform(translationX: (canvas.width - bounds.width * scale) / 2,
                                            y: (canvas.height - bounds.height * scale) / 2))
        let layer = AVMutableVideoCompositionLayerInstruction(assetTrack: image)
        layer.setTransform(placement, at: cursor)
        let instruction = AVMutableVideoCompositionInstruction()
        instruction.timeRange = CMTimeRange(start: cursor, duration: duration)
        instruction.layerInstructions = [layer]
        instructions.append(instruction)
      }
      cursor = cursor + duration
      lengths.append((duration.seconds * 1000).rounded())
    }
    let silence = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".caf")
    defer { if video { try? manager.removeItem(at: silence) } }
    let mix = video ? try await continuousAudio(composition, duration: cursor, voice: audio, file: silence) : nil
    let preset = video ? AVAssetExportPresetHighestQuality : AVAssetExportPresetAppleM4A
    guard let exporter = AVAssetExportSession(asset: composition, presetName: preset) else { throw Failure.output }
    if video {
      let visual = AVMutableVideoComposition()
      visual.renderSize = canvas
      visual.frameDuration = CMTime(value: 1, timescale: 30)
      visual.instructions = instructions
      exporter.videoComposition = visual
      exporter.audioMix = mix
    }
    exporter.outputURL = target
    exporter.outputFileType = video ? .mp4 : .m4a
    exporter.timeRange = CMTimeRange(start: .zero, duration: cursor)
    await exporter.export()
    guard exporter.status == .completed else { throw Failure.output }
    let check = AVURLAsset(url: target)
    guard try await check.load(.isPlayable),
          abs(try await check.load(.duration).seconds - cursor.seconds) < 0.12,
          !(try await check.loadTracks(withMediaType: video ? .video : .audio)).isEmpty
    else { throw Failure.output }
    if video {
      let sounds = try await check.loadTracks(withMediaType: .audio)
      guard sounds.count == 1 else { throw Failure.output }
      let span = try await sounds[0].load(.timeRange)
      guard abs(span.start.seconds) < 0.06, abs(span.end.seconds - cursor.seconds) < 0.12 else { throw Failure.output }
    }
    return lengths
  }
}
