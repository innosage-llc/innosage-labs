import AVFoundation
import ImageIO

// Exercise the real encoder on a Mac. No camera, microphone or user files.
@main
struct MovieTest {
  static func main() async throws {
    checkBackgroundPolicy()
    let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    if CommandLine.arguments.count == 3 && CommandLine.arguments[2] == "black" {
      for file in try record(root, startedBlack: true) { print(file.path) }
      return
    }
    if CommandLine.arguments.count == 4 {
      if CommandLine.arguments[3] == "import" {
        let store = try InterviewStorage(root: root)
        let leaf = CommandLine.arguments[2]
        let invalid = try await store.importVideo("../" + leaf, label: "Name.mov", cache: root)
        precondition(invalid == nil)
        let imported = try await store.importVideo(leaf, label: "Name.mov", cache: root)
        let restored = try await InterviewStorage(root: root).savedVideos()
        precondition(restored.count == 1 && restored[0].id == imported?.id)
        precondition(restored[0].entry["importName"] as? String == "Name.mov")
        precondition(restored[0].hasAudio)
        print(restored[0].url.path)
        return
      }
      if CommandLine.arguments[3] == "smaller" {
        try await checkSmaller(root, id: CommandLine.arguments[2])
        return
      }
      try await checkSavedAudio(root, id: CommandLine.arguments[2], fixture: CommandLine.arguments[3])
      return
    }
    let files = try record(root)
    try await checkLibrary(root, files: files)
    for file in files { print(file.path) }
  }

  static func checkBackgroundPolicy() {
    let gate = InterviewCaptureGate()
    let cameraTap = gate.epoch, currentMic = gate.microphoneEpoch
    gate.invalidate() // Sleep, Home, camera interruption
    precondition(gate.epoch != cameraTap && gate.microphoneEpoch == currentMic)
    gate.invalidate() // An overlapping background event still cannot revoke the old live mic.
    precondition(gate.microphoneEpoch == currentMic)
    gate.invalidate(audio: true)
    precondition(gate.microphoneEpoch != currentMic)
    for recording in [false, true] {
      for engine in [false, true] {
        for authorized in [false, true] {
          precondition(InterviewCaptureGate.keepsAudio(recording: recording, engine: engine, authorized: authorized) ==
                       (recording && engine && authorized))
        }
      }
    }
    // Device slept 60s while muted. The next captured sample still maps to the
    // resumed take's wall elapsed time, rather than back into the muted interval.
    let resumed = InterviewCaptureClock.timeline(sampleHost: 10.9, observedHost: 11.0, observedElapsed: 71.0)
    precondition(abs(resumed - 70.9) < 0.000_001)
  }

  static func checkSmaller(_ root: URL, id: String) async throws {
    let sizeCheck = SmallerVideoJob()
    let originalBytes: Int64 = 5_000_000_000
    try sizeCheck.checkSize(originalBytes - 1, original: originalBytes)
    for size in [originalBytes, originalBytes + 1] {
      do {
        try sizeCheck.checkSize(size, original: originalBytes)
        fatalError("reported success without a reduction")
      } catch SmallerVideoFailure.notSmaller {}
    }
    for size: Int64? in [nil, 0] {
      do {
        try sizeCheck.checkSize(size, original: originalBytes)
        fatalError("accepted missing or empty output")
      } catch SmallerVideoFailure.encoder {}
    }
    sizeCheck.cancel()
    do {
      try sizeCheck.checkSize(originalBytes, original: originalBytes)
      fatalError("reported no reduction after cancellation")
    } catch SmallerVideoFailure.cancelled {}

    let profiles = try [1.5, 2, 2.5].map { try SmallerVideoJob.compressionOptions($0, pixels: 1280 * 720) }
    let qualities = profiles.map { $0[0].1[AVVideoQualityKey] as! Double }
    precondition(qualities[0] < qualities[1] && qualities[1] == 0.50 && qualities[1] < qualities[2])
    precondition(profiles[1].map { $0.0 } == [.hevc, .hevc, .h264])
    precondition(profiles[1][0].1[AVVideoAverageBitRateKey] == nil)
    precondition(profiles[1][1].1[AVVideoAverageBitRateKey] as? Int == 1_843_200)
    let start = CMTime(value: 120, timescale: 1000)
    let full = CMTimeRange(start: start, duration: CMTime(value: 8, timescale: 1))
    try SmallerVideoJob.validateAudio(full, full)
    for bad in [CMTimeRange(start: .zero, duration: full.duration),
                CMTimeRange(start: start, duration: full.duration - CMTime(value: 1024, timescale: 48000))] {
      do {
        try SmallerVideoJob.validateAudio(full, bad)
        fatalError("accepted a shifted or truncated AAC track")
      } catch SmallerVideoFailure.encoder {}
    }
    let storage = try InterviewStorage(root: root)
    let original = await storage.savedVideo(id)!
    let cancelled = SmallerVideoJob()
    cancelled.cancel()
    do {
      _ = try await storage.smallerCopy(id, bitsPerPixel: 2, job: cancelled)
      fatalError("cancelled job wrote a recording")
    } catch SmallerVideoFailure.cancelled {}
    let before = try await storage.savedVideos()
    precondition(before.count == 1)
    let job = SmallerVideoJob()
    let copy = try await storage.smallerCopy(id, bitsPerPixel: 2, job: job)
    let reopened = try InterviewStorage(root: root)
    let items = try await reopened.savedVideos()
    let saved = items.first { $0.id == copy.id }!
    precondition(items.count == 2 && saved.id != id && job.progress == 100)
    precondition(saved.hasAudio && abs(saved.durationMs - original.durationMs) < 50)
    precondition(saved.entry["originalVideoBytes"] as? Int64 == original.entry["sizeBytes"] as? Int64)
    let documents = root.appendingPathComponent("Extraction", isDirectory: true)
    let derived = try await reopened.prepareAudio(saved.id, documents: documents)
    precondition(derived != nil)
    let pending = try reopened.pendingFile()
    precondition(pending == nil)
    let removed = try reopened.removeVideo(id)
    let remaining = await reopened.savedVideo(saved.id)
    precondition(removed && remaining != nil)
    print(saved.url.path)
  }

  static func checkSavedAudio(_ root: URL, id: String, fixture: String) async throws {
    let storage = try InterviewStorage(root: root)
    let documents = root.appendingPathComponent("Extraction", isDirectory: true)
    guard let clip = await storage.savedVideo(id), clip.hasAudio,
          SavedInterview.capturedAudio(clip.url) == nil else { fatalError("missing legacy video") }
    if fixture == "over-duration" {
      precondition(clip.durationMs > 14_400_000)
      do {
        _ = try await storage.prepareAudio(id, documents: documents)
        fatalError("accepted an over-duration movie")
      } catch InterviewAudioFailure.tooLong { return }
    }
    guard let uri = try await storage.prepareAudio(id, documents: documents),
          let audio = URL(string: uri) else { fatalError("could not open legacy video") }
    let movie = SavedInterview.asset(clip.url)
    let track = try await movie.loadTracks(withMediaType: .audio).first!
    let segments = try await track.load(.segments)
    let start = segments.last!.timeMapping.target.start
    if fixture == "delayed" {
      precondition(segments.count == 2 && segments[0].isEmpty && start.seconds > 0)
    } else {
      let bytes = try await track.load(.totalSampleDataLength)
      precondition(fixture == "long" && bytes > 48 * 1024 * 1024 && start == .zero)
    }
    let end = try await movie.load(.duration)
    let duration = try await SavedInterview.asset(audio).load(.duration)
    precondition(abs((start + duration - end).seconds) < (fixture == "delayed" ? 0.001 : 0.025))
    let metadata = try Data(contentsOf: audio.appendingPathExtension("subtitle-offset-ms"))
    let timing = try JSONDecoder().decode([String: Int].self, from: metadata)
    precondition(timing["offsetMs"] == Int((start.seconds * 1000).rounded()))
    precondition(timing["durationMs"] == Int(clip.durationMs))
    let reopened = try await InterviewStorage(root: root).prepareAudio(id, documents: documents)
    precondition(reopened == uri)
  }

  static func record(_ root: URL, startedBlack: Bool = false) throws -> [URL] {
    let storage = try InterviewStorage(root: root)
    var files: [URL] = []
    let queue = DispatchQueue(label: "Interview test")
    let cases = startedBlack ? [(true, true), (true, true)] : [(true, true), (false, false), (true, false)]
    for (allowAudio, audio) in cases {
      let file = storage.newFile()
      let movie = try InterviewMovie(file: file, transform: audio ? .identity : CGAffineTransform(rotationAngle: .pi / 2),
                                     allowAudio: allowAudio, startedBlack: startedBlack)
      var buf: CVPixelBuffer?
      CVPixelBufferCreate(nil, 1280, 720, kCVPixelFormatType_32BGRA, nil, &buf)
      let sample = buf!
      CVPixelBufferLockBaseAddress(sample, [])
      memset(CVPixelBufferGetBaseAddress(sample)!, 255, CVPixelBufferGetDataSize(sample))
      CVPixelBufferUnlockBaseAddress(sample, [])
      for i in 0..<90 {
        let time = Double(i) / 30
        let middle = (30..<60).contains(i)
        let black = startedBlack ? files.isEmpty || !middle : middle
        if black { movie.blackout(at: time) }
        else { movie.picture(sample, at: time) }
        if audio && (startedBlack || i < 45 || i >= 75) {
          let tone = (0..<1600).map { Int16(sin(2 * Double.pi * 440 * Double($0 + i * 1600) / 48000) * 12000) }
          movie.sound(tone, at: time)
        } else { movie.silence(until: time + 1.0/30) }
        Thread.sleep(forTimeInterval: 1.0/30)
      }
      let done = DispatchSemaphore(value: 0)
      movie.finish(at: 3, on: queue) { success in
        precondition(success)
        done.signal()
      }
      precondition(done.wait(timeout: .now() + 15) == .success)
      let block = root.appendingPathComponent("Saved")
      precondition(movie.receivedAudio == audio)
      // A restart before the marker write must recover an audible movie,
      // a no-track movie and a muted movie containing a silent AAC track.
      let reopened = try InterviewStorage(root: root)
      let candidate = try reopened.pendingFile()
      precondition(candidate?.lastPathComponent == file.lastPathComponent)
      let recovered = try reopened.pending()!
      precondition(SavedInterview.capturedAudio(recovered.file) == nil)
      precondition(recovered.silent == !audio)
      if files.isEmpty {
        try Data().write(to: block)
        do { try storage.commit(file, silent: false); fatalError("false success") } catch {}
        let recovered = try InterviewStorage(root: root).pending()
        precondition(recovered?.file.lastPathComponent == file.lastPathComponent && recovered?.silent == false)
        try FileManager.default.removeItem(at: block)
      }
      let saved = try reopened.commit(recovered.file, silent: recovered.silent)
      let pending = try storage.pending()
      precondition(pending == nil)
      files.append(saved)
    }
    return files
  }

  static func checkLibrary(_ root: URL, files: [URL]) async throws {
    // Reopen with a new storage instance and exercise the same asset path as JS.
    let storage = try InterviewStorage(root: root)
    let manager = FileManager.default
    let saved = files[0].deletingLastPathComponent()
    let pending = storage.newFile()
    let other = saved.appendingPathComponent("notes.mp4")
    let invalid = saved.appendingPathComponent(UUID().uuidString + ".mp4")
    let link = saved.appendingPathComponent(UUID().uuidString + ".mp4")
    try manager.copyItem(at: files[0], to: pending)
    try manager.copyItem(at: files[0], to: other)
    try Data("partial".utf8).write(to: invalid)
    do {
      _ = try SavedInterview.recoveredAudio(invalid)
      fatalError("unreadable media classified as silence")
    } catch {}
    try manager.createSymbolicLink(at: link, withDestinationURL: pending)
    let videos = try await storage.savedVideos()
    precondition(videos.map(\.id) == files.reversed().map(\.lastPathComponent))
    let documents = root.appendingPathComponent("Documents", isDirectory: true)
    let derivatives = documents.appendingPathComponent("recorder-interview-audio", isDirectory: true)
    let missing = try await storage.savedVideoUri(pending.lastPathComponent, documents: documents)
    precondition(missing == nil && !manager.fileExists(atPath: documents.path))
    let noSpeech = try await storage.prepareAudio(files[2].lastPathComponent, documents: documents)
    precondition(noSpeech == nil && !manager.fileExists(atPath: documents.path))
    // A legacy Saved movie has no flag. It remains accessible with its AAC.
    let legacy = saved.appendingPathComponent(UUID().uuidString + ".mp4")
    try Data(contentsOf: files[0]).write(to: legacy)
    let reopened = await storage.savedVideo(legacy.lastPathComponent)
    precondition(SavedInterview.capturedAudio(legacy) == nil && reopened?.hasAudio == true)
    try manager.removeItem(at: legacy)
    // Add a sparse free-space box. A movie over 256 MiB must not require
    // loading or copying the picture stream into JS to prepare its audio.
    let original = files[0]
    let handle = try FileHandle(forWritingTo: original)
    let end = try handle.seekToEnd()
    try handle.write(contentsOf: Data([0x10, 0, 0, 0, 0x66, 0x72, 0x65, 0x65]))
    try handle.truncate(atOffset: end + 256 * 1024 * 1024)
    try handle.close()
    let extraction = root.appendingPathComponent("Extraction", isDirectory: true)
    let first = try await storage.prepareAudio(original.lastPathComponent, documents: extraction)
    let second = try await storage.prepareAudio(original.lastPathComponent, documents: extraction)
    precondition(first != nil && first == second)
    let removalTarget = saved.appendingPathComponent(UUID().uuidString + ".mp4")
    try manager.copyItem(at: files[2], to: removalTarget)
    let rejectedLink = try storage.removeVideo(link.lastPathComponent)
    let rejectedEscape = try storage.removeVideo("../Pending/" + pending.lastPathComponent)
    let removed = try storage.removeVideo(removalTarget.lastPathComponent)
    let retried = try storage.removeVideo(removalTarget.lastPathComponent)
    precondition(!rejectedLink && !rejectedEscape && removed && retried)
    precondition(!manager.fileExists(atPath: removalTarget.path) && manager.fileExists(atPath: pending.path))
    for _ in 0..<2 {
      let source = try await storage.savedVideoUri(files[0].lastPathComponent, documents: documents)
      let excluded = try derivatives.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
      let contents = try manager.contentsOfDirectory(atPath: derivatives.path)
      precondition(source == files[0].absoluteString && excluded == true && contents.isEmpty)
    }
    try manager.removeItem(at: derivatives)
    try manager.createSymbolicLink(at: derivatives, withDestinationURL: saved)
    do {
      _ = try await storage.savedVideoUri(files[0].lastPathComponent, documents: documents)
      fatalError("followed audio directory link")
    } catch {}
    for (index, file) in files.enumerated() {
      guard let video = await storage.savedVideo(file.lastPathComponent),
            let poster = await video.poster(), poster.hasPrefix("data:image/jpeg;base64,"),
            let bytes = Data(base64Encoded: String(poster.dropFirst("data:image/jpeg;base64,".count))),
            let source = CGImageSourceCreateWithData(bytes as CFData, nil),
            let frame = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fatalError("missing movie or poster") }
      precondition(video.url == file && video.createdAt > 1_000_000_000_000)
      precondition(video.hasAudio == (index == 0) && abs(video.durationMs - 3000) < 50)
      precondition(max(frame.width, frame.height) <= 720 && (frame.width > frame.height) == (index == 0))
    }
    for id in [pending.lastPathComponent, other.lastPathComponent, invalid.lastPathComponent,
               link.lastPathComponent, files[0].absoluteString, files[0].path,
               "../Pending/" + pending.lastPathComponent, "nested/" + files[0].lastPathComponent] {
      let rejected = await storage.savedVideo(id)
      precondition(rejected == nil)
    }
    for file in [link, invalid, other, pending] { try manager.removeItem(at: file) }

    let redirected = try InterviewStorage(root: root.appendingPathComponent("redirected", isDirectory: true))
    try manager.createSymbolicLink(at: redirected.root.appendingPathComponent("Saved"), withDestinationURL: saved)
    let hidden = try await redirected.savedVideos()
    let inaccessible = await redirected.savedVideo(files[0].lastPathComponent)
    precondition(hidden.isEmpty && inaccessible == nil)
  }
}
