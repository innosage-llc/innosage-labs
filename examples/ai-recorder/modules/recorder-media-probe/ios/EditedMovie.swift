import AVFoundation

// The Files picker hands us a private copy. Render the presentation range
// itself, not an export with compressed samples hidden behind another edit.
enum EditedMovie {
  enum Failure: String, Error { case timeline, storage, noAudio, format }

  private static func local(_ uri: String, cache: URL, group: String, source: Bool) throws -> URL {
    guard let url = URL(string: uri), url.isFileURL, url.host?.isEmpty != false,
          url.deletingLastPathComponent().resolvingSymlinksInPath().path ==
            cache.resolvingSymlinksInPath().appendingPathComponent(group).path,
          UUID(uuidString: String(url.lastPathComponent.prefix(36))) != nil,
          (source ? [".mp4", ".mov"] : [".pending.m4a"]).contains(url.lastPathComponent.dropFirst(36).lowercased()),
          let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
          info.isRegularFile == true, info.isSymbolicLink != true, let size = info.fileSize,
          source ? size > 0 : size == 0 else { throw Failure.storage }
    return url.resolvingSymlinksInPath()
  }

  static func render(_ uri: String, target: String, cache: URL, start: Double, end: Double,
                     check: () throws -> Void) async throws -> Int {
    try check()
    let file = try local(uri, cache: cache, group: "DocumentPicker", source: true)
    let asset = AVURLAsset(url: file, options: [
      AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue,
      AVURLAssetPreferPreciseDurationAndTimingKey: true
    ])
    let tracks = try await asset.loadTracks(withMediaType: .audio)
    guard let track = tracks.first else { throw Failure.noAudio }
    let (edits, formats) = try await track.load(.segments, .formatDescriptions)
    guard tracks.count == 1, formats.count == 1,
          CMFormatDescriptionGetMediaSubType(formats[0]) == kAudioFormatMPEG4AAC,
          let format = CMAudioFormatDescriptionGetStreamBasicDescription(formats[0])?.pointee,
          let rate = CMTimeScale(exactly: format.mSampleRate), rate > 0, format.mChannelsPerFrame > 0
    else { throw Failure.format }
    guard (1...2).contains(edits.count), let edit = edits.last, !edit.isEmpty else { throw Failure.timeline }
    let mapping = edit.timeMapping
    let range = mapping.target
    guard range.start.isNumeric, range.duration.isNumeric, range.duration > .zero,
          mapping.source.start.isNumeric, mapping.source.start >= .zero,
          mapping.source.duration == range.duration, mapping.source.end.isNumeric,
          abs(range.start.seconds - start) < 0.5 / Double(rate),
          abs(range.end.seconds - end) < 0.5 / Double(rate),
          edits.count == 1 ? range.start == .zero :
            edits[0].isEmpty && edits[0].timeMapping.target.start == .zero &&
            edits[0].timeMapping.target.end == range.start else { throw Failure.timeline }

    // AVAssetReader alone retimes packet gaps: a 2049-sample stts entry
    // still decodes only 1024 AAC-LC frames. Preserve its 1025-frame gap,
    // discard physically present samples beyond shortened entries, and
    // never place preroll or an edit's hidden suffix in the output.
    guard format.mFramesPerPacket == 1024, format.mChannelsPerFrame <= 2,
          let cursor = track.makeSampleCursorAtFirstSampleInDecodeOrder()
    else { throw Failure.format }
    let first = mapping.source.start.convertScale(rate, method: .roundTowardPositiveInfinity).value
    let last = mapping.source.end.convertScale(rate, method: .roundTowardNegativeInfinity).value
    guard first >= 0, last > first else { throw Failure.timeline }
    let stage = try local(target, cache: cache, group: "recorder-audio-stage", source: false)
    try write(file, cursor: cursor, description: formats[0], stage: stage,
              rate: rate, channels: format.mChannelsPerFrame, first: first, last: last, check: check)
    try check()
    guard let bytes = try? FileManager.default.attributesOfItem(atPath: stage.path)[.size] as? Int,
          bytes > 0, let saved = try? AVAudioFile(forReading: stage),
          saved.length == last - first, saved.fileFormat.sampleRate == Double(rate)
    else { throw Failure.storage }
    return bytes
  }

  private static func write(_ file: URL, cursor: AVSampleCursor, description: CMFormatDescription,
                            stage: URL, rate: CMTimeScale, channels: UInt32, first: Int64,
                            last: Int64, check: () throws -> Void) throws {
    let input = AVAudioFormat(cmAudioFormatDescription: description)
    guard let pcm = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(rate),
                                  channels: channels, interleaved: true),
          let converter = AVAudioConverter(from: input, to: pcm),
          let decoded = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: 1024),
          let output = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: 1024),
          let from = decoded.int16ChannelData?[0], let to = output.int16ChannelData?[0]
    else { throw Failure.format }
    converter.primeMethod = .none
    converter.magicCookie = input.magicCookie
    let source = try FileHandle(forReadingFrom: file)
    defer { try? source.close() }

    // The JS picker owns this empty path through probe and atomic commit.
    // Create a private file without overwriting any new entry at that URL.
    var out = AudioStreamBasicDescription()
    out.mFormatID = kAudioFormatMPEG4AAC
    out.mChannelsPerFrame = channels
    out.mSampleRate = Double(rate)
    out.mFramesPerPacket = 1024
    var handle: ExtAudioFileRef?
    try check()
    guard unlink(stage.path) == 0,
          ExtAudioFileCreateWithURL(stage as CFURL, kAudioFileM4AType, &out, nil, 0, &handle) == noErr,
          let writer = handle else { throw Failure.storage }
    defer { if handle != nil { ExtAudioFileDispose(writer) } }
    guard ExtAudioFileSetProperty(writer, kExtAudioFileProperty_ClientDataFormat,
      UInt32(MemoryLayout<AudioStreamBasicDescription>.size), pcm.streamDescription) == noErr
    else { throw Failure.format }

    func append(_ frames: Int64, offset: Int? = nil) throws {
      output.frameLength = UInt32(frames)
      let count = Int(frames) * Int(channels)
      if let offset {
        to.update(from: from.advanced(by: offset * Int(channels)), count: count)
      } else {
        memset(to, 0, count * MemoryLayout<Int16>.size)
      }
      guard ExtAudioFileWrite(writer, output.frameLength, output.audioBufferList) == noErr
      else { throw Failure.storage }
    }

    var next: CMTime = .zero
    var written = first
    repeat {
      try check()
      let duration = cursor.currentSampleDuration
      guard cursor.presentationTimeStamp == next, cursor.decodeTimeStamp == next,
            duration.isNumeric, duration > .zero else { throw Failure.timeline }
      let start = next.convertScale(rate, method: .roundHalfAwayFromZero).value
      next = next + duration
      let stop = next.convertScale(rate, method: .roundHalfAwayFromZero).value
      guard next.isNumeric, start >= 0, stop > start else { throw Failure.timeline }
      if start >= last { continue }
      try autoreleasepool {
        let r = cursor.currentSampleStorageRange
        // Bound one untrusted allocation by the AAC-LC access unit format
        // (6144 bits per channel), not a quota on file size or packet count.
        guard cursor.currentChunkStorageURL.map({ $0.path == file.path }) ?? true,
              r.offset >= 0, r.length > 0, r.length <= 768 * Int64(channels) else { throw Failure.format }
        try source.seek(toOffset: UInt64(r.offset))
        guard let data = try source.read(upToCount: Int(r.length)), data.count == r.length else { throw Failure.timeline }
        let packet = AVAudioCompressedBuffer(format: input, packetCapacity: 1, maximumPacketSize: data.count)
        packet.packetCount = 1
        packet.byteLength = UInt32(data.count)
        packet.packetDescriptions?[0] = AudioStreamPacketDescription(mStartOffset: 0, mVariableFramesInPacket: 0,
                                                                     mDataByteSize: packet.byteLength)
        data.copyBytes(to: packet.data.assumingMemoryBound(to: UInt8.self), count: data.count)
        var sent = false
        var error: NSError?
        decoded.frameLength = 0
        let status = converter.convert(to: decoded, error: &error) { _, state in
          if sent { state.pointee = .noDataNow; return nil }
          sent = true
          state.pointee = .haveData
          return packet
        }
        guard status == .haveData, sent, error == nil, decoded.frameLength == 1024 else { throw Failure.timeline }
      }
      let visible = max(first, start)
      let count = min(last - start, stop - start, 1024) - (visible - start)
      if count > 0 {
        guard visible >= written else { throw Failure.timeline }
        while written < visible {
          try check()
          let n = min(visible - written, 1024)
          try append(n)
          written += n
        }
        try append(count, offset: Int(visible - start))
        written += count
      }
    } while cursor.stepInDecodeOrder(byCount: 1) == 1
    try check()
    guard written == last else { throw Failure.timeline }
    handle = nil
    guard ExtAudioFileDispose(writer) == noErr else { throw Failure.storage }
  }
}
