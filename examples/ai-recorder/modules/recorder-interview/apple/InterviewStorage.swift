import Foundation
import AVFoundation
import ImageIO
import UniformTypeIdentifiers
import Darwin

enum InterviewAudioFailure: Error {
  case timeline, tooLarge, tooLong
}

struct SavedInterview {
  let url: URL
  let createdAt: Double
  let durationMs: Double
  let hasAudio: Bool

  var id: String { url.lastPathComponent }

  fileprivate static let importKey = "co.innosage.recorder.importName"
  private static let sourceSizeKey = "co.innosage.recorder.sourceBytes"

  static func markCopy(of size: Int64, at file: URL) throws {
    var bytes = size.littleEndian
    guard setxattr(file.path, sourceSizeKey, &bytes, 8, 0, XATTR_NOFOLLOW) == 0 else {
      throw InterviewFailure.storage
    }
  }

  var entry: [String: Any] {
    var fields: [String: Any] = ["id": id, "createdAt": createdAt, "durationMs": durationMs, "hasAudio": hasAudio]
    if let size = try? Self.regularSize(url) { fields["sizeBytes"] = size }
    var name = [UInt8](repeating: 0, count: 1024)
    let count = getxattr(url.path, Self.importKey, &name, 1024, 0, XATTR_NOFOLLOW)
    if count > 0 {
      fields["importName"] = String(decoding: name.prefix(count), as: UTF8.self)
      return fields
    }
    var bytes: Int64 = 0
    if getxattr(url.path, Self.sourceSizeKey, &bytes, 8, 0, XATTR_NOFOLLOW) == 8 {
      fields["originalVideoBytes"] = Int64(littleEndian: bytes)
    }
    return fields
  }

  // A muted camera still writes AAC silence to preserve the movie clock. Keep
  // the actual capture result on the same inode through save, retry and removal.
  private static let microphoneKey = "co.innosage.recorder.microphone"
  static func markAudio(_ captured: Bool, at url: URL) throws {
    var flag: UInt8 = captured ? 1 : 0
    guard setxattr(url.path, microphoneKey, &flag, 1, 0, XATTR_NOFOLLOW) == 0 else {
      throw InterviewFailure.storage
    }
  }

  static func capturedAudio(_ url: URL) -> Bool? {
    var flag: UInt8 = 0
    let size = getxattr(url.path, microphoneKey, &flag, 1, 0, XATTR_NOFOLLOW)
    guard size == 1, flag <= 1 else { return nil }
    return flag == 1
  }

  // Only needed when a restart interrupted the microphone marker write. Decode
  // the audio track alone in bounded chunks. Never turn an I/O failure into silence.
  static func recoveredAudio(_ file: URL) throws -> Bool {
    if let captured = capturedAudio(file) { return captured }
    let source = asset(file)
    let tracks = source.tracks
    guard tracks.contains(where: { $0.mediaType == .video }) else { throw InterviewFailure.storage }
    let audio = tracks.filter { $0.mediaType == .audio }
    guard let track = audio.first else { return false }
    guard audio.count == 1 else { throw InterviewFailure.storage }
    let reader = try AVAssetReader(asset: source)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { throw InterviewFailure.storage }
    reader.add(output)
    guard reader.startReading() else { throw InterviewFailure.storage }
    defer { if reader.status == .reading { reader.cancelReading() } }
    var samples = [Int16](repeating: 0, count: 4096)
    var readSamples = false
    while let sample = output.copyNextSampleBuffer() {
      guard CMSampleBufferDataIsReady(sample), let block = CMSampleBufferGetDataBuffer(sample)
      else { throw InterviewFailure.storage }
      let length = CMBlockBufferGetDataLength(block)
      guard length > 0, length.isMultiple(of: 2) else { throw InterviewFailure.storage }
      var offset = 0
      while offset < length {
        let bytes = min(samples.count * 2, length - offset)
        let result = samples.withUnsafeMutableBytes {
          CMBlockBufferCopyDataBytes(block, atOffset: offset, dataLength: bytes, destination: $0.baseAddress!)
        }
        guard result == kCMBlockBufferNoErr else { throw InterviewFailure.storage }
        // Allow up to two 16-bit quantization levels of AAC rounding noise.
        if samples.prefix(bytes / 2).contains(where: { $0 < -2 || $0 > 2 }) { return true }
        readSamples = true
        offset += bytes
      }
    }
    guard readSamples, reader.status == .completed else { throw InterviewFailure.storage }
    return false
  }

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
  private static let gate = NSLock()
  private static var busy = Set<String>()
  let root: URL
  var continuationID: UUID?
  private var staging: URL { root.appendingPathComponent("Pending", isDirectory: true) }
  private var saved: URL { root.appendingPathComponent("Saved", isDirectory: true) }

  init(root: URL? = nil) throws {
    let base = try root ?? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: true)
      .appendingPathComponent("RecorderInterviews", isDirectory: true)
    self.root = base
    try Self.createPrivateDirectory(base)
    try Self.createDirectory(staging)
    #if os(iOS)
    // Keep unfinished takes encrypted yet writable while an authorized active
    // microphone continues after lock. Do not change existing saved files.
    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                                          ofItemAtPath: staging.path)
    #endif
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

  // Captures, smaller copies and imports use generated names. The bridge accepts opaque names, never paths
  // or arbitrary file URLs. Check the directory and leaf without following links.
  private static func validID(_ id: String) -> Bool {
    id.utf8.count == 40 && (id.hasSuffix(".mp4") || id.hasSuffix(".mov")) &&
      UUID(uuidString: String(id.dropLast(4)))?.uuidString == String(id.dropLast(4))
  }

  private func recording(_ id: String, in directory: URL) -> (url: URL, createdAt: Date)? {
    guard Self.validID(id), Self.isDirectory(root), Self.isDirectory(directory) else { return nil }
    let url = directory.appendingPathComponent(id)
    guard let info = try? FileManager.default.attributesOfItem(atPath: url.path),
          info[.type] as? FileAttributeType == .typeRegular,
          info[.referenceCount] as? Int == 1,
          let createdAt = info[.creationDate] as? Date else { return nil }
    return (url, createdAt)
  }

  // The picker already made an independent cache copy. Never accept an arbitrary path.
  func importVideo(_ cacheName: String, label: String, cache: URL? = nil) async throws -> SavedInterview? {
    let ext = String(cacheName.suffix(4)).lowercased()
    guard cacheName.utf8.count == 40, [".mp4", ".mov"].contains(ext),
          UUID(uuidString: String(cacheName.dropLast(4)))?.uuidString == String(cacheName.dropLast(4)).uppercased(),
          label.lowercased().hasSuffix(ext), label.utf8.count <= 1024 else { return nil }
    let base = try cache ?? FileManager.default.url(for: .cachesDirectory, in: .userDomainMask,
                                                    appropriateFor: nil, create: false)
    let picker = base.appendingPathComponent("DocumentPicker", isDirectory: true)
    let source = picker.appendingPathComponent(cacheName)
    guard Self.isDirectory(picker), let size = try SavedInterview.regularSize(source), size > 0 else { return nil }
    let asset = SavedInterview.asset(source)
    guard let (playable, duration, tracks) = try? await asset.load(.isPlayable, .duration, .tracks),
          playable, duration.isNumeric, duration.seconds > 0,
          tracks.contains(where: { $0.mediaType == .video }) else { return nil }
    try Self.createDirectory(saved)
    let to = saved.appendingPathComponent(UUID().uuidString + ext)
    let audio = tracks.contains { $0.mediaType == .audio }
    try SavedInterview.markAudio(audio, at: source)
    let name = Array(label.utf8)
    guard setxattr(source.path, SavedInterview.importKey, name, name.count, 0, XATTR_NOFOLLOW) == 0
    else { throw InterviewFailure.storage }
    try FileManager.default.setAttributes([.creationDate: Date()], ofItemAtPath: source.path)
    try FileManager.default.moveItem(at: source, to: to)
    guard let imported = await savedVideo(to.lastPathComponent) else {
      try? FileManager.default.removeItem(at: to)
      throw InterviewFailure.storage
    }
    return imported
  }

  func savedVideo(_ id: String) async -> SavedInterview? {
    guard let file = recording(id, in: saved) else { return nil }
    let asset = SavedInterview.asset(file.url)
    guard let (readable, duration, tracks) = try? await asset.load(.isReadable, .duration, .tracks),
          readable, duration.isNumeric, duration.seconds > 0,
          tracks.contains(where: { $0.mediaType == .video }) else { return nil }
    return SavedInterview(url: file.url, createdAt: (file.createdAt.timeIntervalSince1970 * 1000).rounded(),
                          durationMs: max(1, (duration.seconds * 1000).rounded()),
                          // Already published movies predate microphone metadata.
                          hasAudio: SavedInterview.capturedAudio(file.url) != false && tracks.contains { $0.mediaType == .audio })
  }

  func savedVideos() async throws -> [SavedInterview] {
    guard Self.isDirectory(root), Self.isDirectory(saved) else { return [] }
    var videos = [SavedInterview]()
    for id in try FileManager.default.contentsOfDirectory(atPath: saved.path) {
      if let video = await savedVideo(id) { videos.append(video) }
    }
    return videos.sorted { $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt > $1.createdAt }
  }

  private func audioFolder(_ documents: URL?) throws -> URL {
    let base = try documents ?? FileManager.default.url(for: .documentDirectory, in: .userDomainMask,
                                                       appropriateFor: nil, create: true)
    let directory = base.appendingPathComponent("recorder-interview-audio", isDirectory: true)
    try Self.createPrivateDirectory(directory)
    return directory
  }

  func savedVideoUri(_ id: String, documents: URL? = nil) async throws -> String? {
    guard let video = await savedVideo(id) else { return nil }
    _ = try audioFolder(documents)
    return video.url.absoluteString
  }

  func prepareAudio(_ id: String, documents: URL? = nil) async throws -> String? {
    guard Self.validID(id), Self.gate.withLock({ Self.busy.insert(id).inserted }) else { return nil }
    defer { Self.gate.withLock { _ = Self.busy.remove(id) } }
    guard let video = await savedVideo(id), video.hasAudio else { return nil }
    return try await video.prepareAudio(in: audioFolder(documents)).absoluteString
  }

  // A partial conversion must never surface as a camera take awaiting recovery.
  func smallerCopy(_ id: String, bitsPerPixel: Double, job: SmallerVideoJob) async throws -> SavedInterview {
    guard Self.validID(id), Self.gate.withLock({ Self.busy.insert(id).inserted }) else {
      throw SmallerVideoFailure.unavailable
    }
    defer { Self.gate.withLock { _ = Self.busy.remove(id) } }
    guard let source = await savedVideo(id), let bytes = try SavedInterview.regularSize(source.url) else {
      throw SmallerVideoFailure.unavailable
    }
    let file = newFile()
    let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("smaller-" + file.lastPathComponent)
    defer { try? FileManager.default.removeItem(at: temporary) }
    try await job.encode(source.url, to: temporary, bitsPerPixel: bitsPerPixel)
    try job.checkSize(SavedInterview.regularSize(temporary), original: bytes)
    try SavedInterview.markAudio(source.hasAudio, at: temporary)
    try SavedInterview.markCopy(of: bytes, at: temporary)
    try job.update(100)
    let target = saved.appendingPathComponent(file.lastPathComponent)
    try FileManager.default.moveItem(at: temporary, to: target)
    guard let copy = await savedVideo(target.lastPathComponent) else {
      try? FileManager.default.removeItem(at: target)
      throw InterviewFailure.storage
    }
    return copy
  }

  // The JS deletion owner removes the transcript and derivative first. Only
  // delete a real, private file. A completed removal can safely be retried.
  func removeVideo(_ id: String) throws -> Bool {
    guard Self.validID(id), Self.isDirectory(root),
          Self.gate.withLock({ Self.busy.insert(id).inserted }) else { return false }
    defer { Self.gate.withLock { _ = Self.busy.remove(id) } }
    let file = saved.appendingPathComponent(id)
    do {
      _ = try FileManager.default.attributesOfItem(atPath: saved.path)
      guard Self.isDirectory(saved) else { return false }
      _ = try FileManager.default.attributesOfItem(atPath: file.path)
      guard recording(id, in: saved) != nil else { return false }
      try FileManager.default.removeItem(at: file)
      return true
    } catch CocoaError.fileReadNoSuchFile { return true }
    catch CocoaError.fileNoSuchFile { return true }
  }

  func newFile() -> URL {
    staging.appendingPathComponent((continuationID ?? UUID()).uuidString).appendingPathExtension("mp4")
  }

  // A writer terminated before finishWriting may have left an incomplete file.
  // Promote only a readable, finalized video. Never show success just for a path.
  func pendingFile() throws -> URL? {
    guard Self.isDirectory(root), Self.isDirectory(staging) else { throw InterviewFailure.storage }
    let files = try FileManager.default.contentsOfDirectory(at: staging, includingPropertiesForKeys: nil)
    guard let file = files.first(where: { recording($0.lastPathComponent, in: staging) != nil && valid($0) })
    else { return nil }
    return staging.appendingPathComponent(file.lastPathComponent)
  }

  func pending() throws -> (file: URL, silent: Bool)? {
    guard let file = try pendingFile() else { return nil }
    return (file, try !SavedInterview.recoveredAudio(file))
  }

  private func valid(_ file: URL) -> Bool {
    guard file.pathExtension == "mp4" else { return false }
    let asset = SavedInterview.asset(file)
    return asset.isReadable && asset.duration.isNumeric && asset.duration.seconds > 0 &&
      !asset.tracks(withMediaType: .video).isEmpty
  }

  @discardableResult
  func commit(_ file: URL, silent: Bool) throws -> URL {
    guard file.deletingLastPathComponent().standardizedFileURL == staging.standardizedFileURL,
          recording(file.lastPathComponent, in: staging) != nil, valid(file) else { throw InterviewFailure.storage }
    try SavedInterview.markAudio(!silent, at: file)
    try Self.createDirectory(saved)
    let target = saved.appendingPathComponent(file.lastPathComponent)
    try FileManager.default.moveItem(at: file, to: target)
    return target
  }
}

private extension SavedInterview {
  // Camera AAC is copied to disk by AVFoundation. Match PRO_SOURCE_LIMIT in
  // ProClient.ts here. Each service still checks its own limits on submission.
  static let maxAudioBytes: Int64 = 512 * 1024 * 1024

  static func regularSize(_ url: URL) throws -> Int64? {
    do {
      let values = try FileManager.default.attributesOfItem(atPath: url.path)
      guard values[.type] as? FileAttributeType == .typeRegular, values[.referenceCount] as? Int == 1,
            let size = values[.size] as? Int64 else { throw InterviewFailure.storage }
      return size
    } catch CocoaError.fileReadNoSuchFile { return nil }
  }

  // The target clock includes a possible leading gap. The source clock can
  // include AAC encoder priming, which must never shift the subtitles.
  static func audioRange(_ edits: [AVAssetTrackSegment], movieDuration: CMTime) throws -> CMTimeRange {
    guard let edit = edits.last, !edit.isEmpty, edits.count <= 2,
          movieDuration.isNumeric, movieDuration > .zero else { throw InterviewAudioFailure.timeline }
    let mapping = edit.timeMapping
    let target = mapping.target
    guard target.start.isNumeric, target.start >= .zero, movieDuration > target.start,
          target.duration.isNumeric, target.duration > .zero,
          (0...0.05).contains(mapping.source.start.seconds),
          mapping.source.duration == target.duration,
          abs(target.end.seconds - movieDuration.seconds) <= 0.1
    else { throw InterviewAudioFailure.timeline }
    if edits.count == 2 {
      let gap = edits[0]
      guard gap.isEmpty, gap.timeMapping.target.start == .zero,
            gap.timeMapping.target.end == target.start else { throw InterviewAudioFailure.timeline }
    }
    return CMTimeRange(start: target.start, end: min(target.end, movieDuration))
  }

  func prepareAudio(in folder: URL) async throws -> URL {
    guard durationMs <= 4 * 60 * 60 * 1000 else { throw InterviewAudioFailure.tooLong }
    let name = url.deletingPathExtension().lastPathComponent + ".m4a"
    let audio = folder.appendingPathComponent(name)
    let title = audio.appendingPathExtension("name")
    let timing = audio.appendingPathExtension("subtitle-offset-ms")
    let pending = folder.appendingPathComponent("." + name)
    if let size = try Self.regularSize(audio) {
      guard size > 0, size <= Self.maxAudioBytes,
            try Self.regularSize(title) != nil, try Self.regularSize(timing) != nil
      else { throw InterviewFailure.storage }
      return audio
    }
    let source = Self.asset(url)
    let tracks = try await source.loadTracks(withMediaType: .audio)
    guard tracks.count == 1, let track = tracks.first else { throw InterviewFailure.storage }
    let (edits, bytes, formats) = try await track.load(.segments, .totalSampleDataLength, .formatDescriptions)
    guard bytes <= Self.maxAudioBytes else { throw InterviewAudioFailure.tooLarge }
    guard bytes > 0, formats.count == 1,
          CMFormatDescriptionGetMediaSubType(formats[0]) == kAudioFormatMPEG4AAC
    else { throw InterviewFailure.storage }
    let range = try Self.audioRange(edits, movieDuration: await source.load(.duration))

    // A previous interruption may have left unpublished files. Never overwrite
    // a published derivative, and never follow a link for any of its sidecars.
    for file in [pending, title, timing] where try Self.regularSize(file) != nil {
      try FileManager.default.removeItem(at: file)
    }
    let composition = AVMutableComposition()
    guard let output = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
    else { throw InterviewFailure.storage }
    try output.insertTimeRange(range, of: track, at: .zero)
    guard let session = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetPassthrough),
          session.supportedFileTypes.contains(.m4a) else { throw InterviewFailure.storage }
    session.fileLengthLimit = Self.maxAudioBytes
    var published = false
    defer {
      if !published {
        for file in [pending, title, timing] { try? FileManager.default.removeItem(at: file) }
      }
    }
    if #available(iOS 18, macOS 15, *) {
      try await session.export(to: pending, as: .m4a)
    } else {
      session.outputURL = pending
      session.outputFileType = .m4a
      await session.export()
      guard session.status == .completed else { throw InterviewFailure.storage }
    }
    let (duration, exported) = try await Self.asset(pending).load(.duration, .tracks)
    guard let size = try Self.regularSize(pending), size > 0,
          exported.count == 1, exported.first?.mediaType == .audio,
          abs(duration.seconds - range.duration.seconds) < 0.025 else { throw InterviewFailure.storage }
    guard size <= Self.maxAudioBytes else { throw InterviewAudioFailure.tooLarge }
    try Task.checkCancellation()
    let offsetMs = (range.start.seconds * 1000).rounded()
    let metadata = try JSONSerialization.data(withJSONObject: ["offsetMs": offsetMs, "durationMs": durationMs])
    try metadata.write(to: timing, options: .withoutOverwriting)
    try Data(id.utf8).write(to: title, options: .withoutOverwriting)
    try FileManager.default.moveItem(at: pending, to: audio)
    published = true
    return audio
  }
}
