import AVFoundation
import Foundation

// The Library never hands a growing media file to the player. Each generation
// is rendered from the immutable takes and published only after validation.
enum JoinedRecording {
  enum Failure: Error { case source, output }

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
    let preset = video ? AVAssetExportPresetHighestQuality : AVAssetExportPresetAppleM4A
    guard let exporter = AVAssetExportSession(asset: composition, presetName: preset) else { throw Failure.output }
    if video {
      let visual = AVMutableVideoComposition()
      visual.renderSize = canvas
      visual.frameDuration = CMTime(value: 1, timescale: 30)
      visual.instructions = instructions
      exporter.videoComposition = visual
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
    return lengths
  }
}
