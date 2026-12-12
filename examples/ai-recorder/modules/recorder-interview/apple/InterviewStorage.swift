import Foundation
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

struct SavedInterview {
  let url: URL
  let createdAt: Double
  let durationMs: Double
  let hasAudio: Bool

  var id: String { url.lastPathComponent }

  // Captured MP4s are self-contained. Never load external references for Library.
  static func asset(_ url: URL) -> AVURLAsset {
    AVURLAsset(url: url, options: [
      AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue
    ])
  }

  // Return a small, correctly oriented image without persisting another private file.
  func poster() async -> String? {
    let generator = AVAssetImageGenerator(asset: Self.asset(url))
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 720, height: 720)
    let jpeg = NSMutableData()
    guard let frame = try? await generator.image(at: .zero),
          let destination = CGImageDestinationCreateWithData(jpeg, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(destination, frame.image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return "data:image/jpeg;base64," + jpeg.base64EncodedString()
  }
}

// Neither directory is exposed to the audio library or picked up by a network job.
// A finished movie is renamed on the same volume. Never retry by making a new take.
struct InterviewStorage {
  let root: URL
  private var staging: URL { root.appendingPathComponent("Pending", isDirectory: true) }
  private var saved: URL { root.appendingPathComponent("Saved", isDirectory: true) }

  init(root: URL? = nil) throws {
    let base = try root ?? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: true)
      .appendingPathComponent("RecorderInterviews", isDirectory: true)
    self.root = base
    try Self.createPrivateDirectory(base)
    try Self.createDirectory(staging)
  }

  private static func isDirectory(_ url: URL) -> Bool {
    let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
    return attributes?[.type] as? FileAttributeType == .typeDirectory
  }

  private static func createDirectory(_ url: URL) throws {
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    guard isDirectory(url) else { throw InterviewFailure.storage }
  }

  private static func createPrivateDirectory(_ url: URL) throws {
    try createDirectory(url)
    var dir = url
    var options = URLResourceValues()
    options.isExcludedFromBackup = true
    try dir.setResourceValues(options)
  }

  // Only files created by newFile(). The bridge accepts opaque names, never paths
  // or arbitrary file URLs. Check the directory and leaf without following links.
  private func recording(_ id: String, in directory: URL) -> (url: URL, createdAt: Date)? {
    guard id.hasSuffix(".mp4"), let uuid = UUID(uuidString: String(id.dropLast(4))),
          uuid.uuidString == id.dropLast(4).uppercased(),
          Self.isDirectory(root), Self.isDirectory(directory) else { return nil }
    let url = directory.appendingPathComponent(id)
    guard let info = try? FileManager.default.attributesOfItem(atPath: url.path),
          info[.type] as? FileAttributeType == .typeRegular,
          info[.referenceCount] as? Int == 1,
          let createdAt = info[.creationDate] as? Date else { return nil }
    return (url, createdAt)
  }

  func savedVideo(_ id: String) async -> SavedInterview? {
    guard let file = recording(id, in: saved) else { return nil }
    let asset = SavedInterview.asset(file.url)
    guard let (readable, duration, tracks) = try? await asset.load(.isReadable, .duration, .tracks),
          readable, duration.isNumeric, duration.seconds > 0,
          tracks.contains(where: { $0.mediaType == .video }) else { return nil }
    return SavedInterview(url: file.url, createdAt: (file.createdAt.timeIntervalSince1970 * 1000).rounded(),
                          durationMs: max(1, (duration.seconds * 1000).rounded()),
                          hasAudio: tracks.contains { $0.mediaType == .audio })
  }

  func savedVideos() async throws -> [SavedInterview] {
    guard Self.isDirectory(root), Self.isDirectory(saved) else { return [] }
    var videos = [SavedInterview]()
    for id in try FileManager.default.contentsOfDirectory(atPath: saved.path) {
      if let video = await savedVideo(id) { videos.append(video) }
    }
    return videos.sorted { $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt > $1.createdAt }
  }

  // The JS audio extractor runs only after an explicit request. Exclude its
  // output directory from backup before returning the source URI.
  func savedVideoUri(_ id: String, documents: URL? = nil) async throws -> String? {
    guard let video = await savedVideo(id) else { return nil }
    let base = try documents ?? FileManager.default.url(for: .documentDirectory, in: .userDomainMask,
                                                       appropriateFor: nil, create: true)
    try Self.createPrivateDirectory(base.appendingPathComponent("recorder-interview-audio", isDirectory: true))
    return video.url.absoluteString
  }

  func newFile() -> URL {
    staging.appendingPathComponent(UUID().uuidString).appendingPathExtension("mp4")
  }

  // A writer terminated before finishWriting may have left an incomplete file.
  // Promote only a readable, finalized video. Never show success just for a path.
  func pending() throws -> URL? {
    let files = try FileManager.default.contentsOfDirectory(at: staging, includingPropertiesForKeys: nil)
    return files.first { recording($0.lastPathComponent, in: staging) != nil && valid($0) }
  }

  private func valid(_ file: URL) -> Bool {
    let asset = SavedInterview.asset(file)
    return asset.isReadable && asset.duration.isNumeric && asset.duration.seconds > 0 &&
      !asset.tracks(withMediaType: .video).isEmpty
  }

  @discardableResult
  func commit(_ file: URL) throws -> URL {
    guard file.deletingLastPathComponent().standardizedFileURL == staging.standardizedFileURL,
          recording(file.lastPathComponent, in: staging) != nil, valid(file) else { throw InterviewFailure.storage }
    try Self.createDirectory(saved)
    let target = saved.appendingPathComponent(file.lastPathComponent)
    try FileManager.default.moveItem(at: file, to: target)
    return target
  }
}
