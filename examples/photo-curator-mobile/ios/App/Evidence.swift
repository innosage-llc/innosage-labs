import AVFoundation
import Photos
import ImageIO
import UniformTypeIdentifiers

extension Request.Kind {
    var jpegByteLimit: Int {
        switch self {
        case .preview, .frames, .clip: 192 * 1024
        case .detail: 512 * 1024
        case .audio: 0
        }
    }
}

extension Media {
    func evidence(_ request: Request, from item: LocalItem, audio: Bool) async throws -> [Data] {
        try await sample(request, from: item, audio: audio).data
    }

    func sample(_ request: Request, from item: LocalItem, audio: Bool) async throws -> (observed: Request, data: [Data]) {
        try request.check(item.asset, audio: audio)
        try Task.checkCancellation()
        if request.kind == .audio {
            let source = try await movie(item)
            defer { withExtendedLifetime(source) {} }
            return (request, [try await pcm(source.asset, request)])
        }
        let limit = request.kind == .detail ? 1280 : 320
        if request.timesMs.isEmpty {
            let image = try Self.upright(try await still(item), limit: request.crop == nil ? limit : 4096)
            return (request, [try Self.jpeg(image, crop: request.crop, limit: limit, bytes: request.kind.jpegByteLimit)])
        }
        let source = try await movie(item)
        defer { withExtendedLifetime(source) {} }
        let generator = AVAssetImageGenerator(asset: source.asset)
        generator.appliesPreferredTrackTransform = true
        let edge = request.crop == nil ? limit : 4096
        generator.maximumSize = CGSize(width: edge, height: edge)
        // Use the frame displayed at the requested time, including the last partial frame.
        generator.requestedTimeToleranceAfter = .zero
        generator.requestedTimeToleranceBefore = CMTime(value: 250, timescale: 1000)
        var observed = request
        observed.timesMs = []
        var result = [Data]()
        for time in request.timesMs {
            try Task.checkCancellation()
            let (image, actual) = try await generator.image(at: .ms(time))
            guard actual.isNumeric else { throw Failure.unavailable }
            let ms = Int(actual.convertScale(1000, method: .roundTowardNegativeInfinity).value)
            // Accept a frame only at its own presentation time inside the approved excerpt.
            guard ms >= request.startMs, ms > (observed.timesMs.last ?? -1),
                  ms <= time, ms >= time - 250 else { throw Failure.insufficientFrames }
            observed.timesMs.append(ms)
            result.append(try Self.jpeg(image, crop: request.crop, limit: limit, bytes: request.kind.jpegByteLimit))
        }
        return (observed, result)
    }

    func thumbnail(_ item: LocalItem, edge: Int) async throws -> CGImage {
        try Task.checkCancellation()
        if item.asset.kind == .video {
            let source = try await movie(item)
            defer { withExtendedLifetime(source) {} }
            let generator = AVAssetImageGenerator(asset: source.asset)
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: edge, height: edge)
            return try await generator.image(at: .zero).image
        }
        return try Self.upright(try await still(item), limit: edge)
    }

    private static func upright(_ data: Data, limit: Int) throws -> CGImage {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: limit,
            kCGImageSourceCreateThumbnailWithTransform: true
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw Failure.unavailable }
        return image
    }

    private static func jpeg(_ original: CGImage, crop: [Double]?, limit: Int, bytes byteLimit: Int) throws -> Data {
        var image = original
        if let crop {
            let width = Double(original.width), height = Double(original.height)
            let region = CGRect(x: crop[0] * width, y: crop[1] * height,
                                width: crop[2] * width, height: crop[3] * height)
            guard let cropped = original.cropping(to: region.integral) else { throw Failure.unavailable }
            image = cropped
        }
        let scale = min(1.0, Double(limit) / Double(max(image.width, image.height)))
        let width = max(1, Int(Double(image.width) * scale))
        let height = max(1, Int(Double(image.height) * scale))
        guard let bitmap = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                     bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                     bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw Failure.unavailable }
        bitmap.interpolationQuality = .high
        bitmap.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let clean = bitmap.makeImage() else { throw Failure.unavailable }
        for quality in [0.82, 0.66, 0.50, 0.35, 0.20] {
            let bytes = NSMutableData()
            guard let writer = CGImageDestinationCreateWithData(bytes, UTType.jpeg.identifier as CFString, 1, nil)
            else { throw Failure.unavailable }
            CGImageDestinationAddImage(writer, clean, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(writer) else { throw Failure.unavailable }
            let sanitized = try stripApplicationMarkers(bytes as Data)
            if sanitized.count <= byteLimit { return sanitized }
        }
        throw Failure.unavailable
    }

    // ImageIO can add a device-specific color profile or EXIF of its own.
    // Inspect only the baseline JPEG produced above. Never pass through original bytes.
    private static func stripApplicationMarkers(_ bytes: Data) throws -> Data {
        guard bytes.starts(with: [0xff, 0xd8]) else { throw Failure.unsafe }
        var out = Data(bytes.prefix(2))
        var i = 2
        while i + 4 <= bytes.count && bytes[i] == 0xff {
            let tag = bytes[i+1]
            if tag == 0xda {
                out.append(bytes[i...])
                return out
            }
            let size = Int(bytes[i+2]) * 256 + Int(bytes[i+3])
            let end = i + 2 + size
            guard size >= 2 && end <= bytes.count else { throw Failure.unsafe }
            if !(0xe0...0xef).contains(tag) && tag != 0xfe { out.append(bytes[i..<end]) }
            i = end
        }
        throw Failure.unsafe
    }

    private func pcm(_ asset: AVAsset, _ request: Request) async throws -> Data {
        guard let track = try await asset.loadTracks(withMediaType: .audio).first else { throw Failure.unavailable }
        let reader = try AVAssetReader(asset: asset)
        reader.timeRange = CMTimeRange(start: .ms(request.startMs), end: .ms(request.endMs))
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false
        ]
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: settings)
        guard reader.canAdd(output) else { throw Failure.unavailable }
        reader.add(output)
        guard reader.startReading() else { throw Failure.unavailable }
        defer { reader.cancelReading() }
        let limit = (request.endMs - request.startMs) * 32
        var data = Data(count: limit)
        var copied = 0
        while let sample = output.copyNextSampleBuffer() {
            try Task.checkCancellation()
            guard let buffer = CMSampleBufferGetDataBuffer(sample) else { throw Failure.unavailable }
            let start = CMTimeSubtract(CMSampleBufferGetPresentationTimeStamp(sample), .ms(request.startMs))
            guard start.isNumeric, abs(start.seconds) < 60 else { throw Failure.unavailable }
            let offset = Int(CMTimeConvertScale(start, timescale: 16000, method: .roundHalfAwayFromZero).value) * 2
            let skip = max(0, -offset), destination = max(0, offset)
            let length = min(limit - destination, CMBlockBufferGetDataLength(buffer) - skip)
            if length <= 0 { continue }
            let status = data.withUnsafeMutableBytes { bytes in
                CMBlockBufferCopyDataBytes(buffer, atOffset: skip, dataLength: length,
                                           destination: bytes.baseAddress!.advanced(by: destination))
            }
            guard status == noErr else { throw Failure.unavailable }
            copied += length
        }
        guard reader.status == .completed, copied > 0 else { throw Failure.unavailable }
        return data
    }
}

extension CMTime {
    static func ms(_ value: Int) -> CMTime { CMTime(value: Int64(value), timescale: 1000) }
}

struct SharedFiles: Identifiable {
    let id = UUID()
    let directory: URL
    let urls: [URL]
    func remove() { try? FileManager.default.removeItem(at: directory) }
}

extension Media {
    func export(_ items: [(LocalItem, Decision?)]) async throws -> SharedFiles {
        guard !items.isEmpty else { throw Failure.empty }
        let directory = try Temporary.directory()
        do {
            var urls = [URL]()
            for (item, pick) in items {
                try Task.checkCancellation()
                if item.asset.kind == .photo && item.fileURL == nil && Endpoint.internalBuild {
                    // Share the local Photos resource byte for byte. Never undo
                    // a user's edits by falling back to an unadjusted resource.
                    let resources = PHAssetResource.assetResources(for: try item.localAsset())
                    let adjusted = resources.contains { $0.type == .adjustmentData }
                    let preferred = resources.first { $0.type == .fullSizePhoto }
                    guard let resource = preferred ?? (adjusted ? nil : resources.first { $0.type == .photo }),
                          let ext = UTType(resource.uniformTypeIdentifier)?.preferredFilenameExtension
                    else { throw Failure.unavailable }
                    let photo = directory.appending(path: item.id).appendingPathExtension(ext)
                    let options = PHAssetResourceRequestOptions()
                    options.isNetworkAccessAllowed = false
                    try await PHAssetResourceManager.default().writeData(for: resource, toFile: photo, options: options)
                    urls.append(photo)
                } else if item.asset.kind != .video {
                    let data = try await still(item)
                    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                          let type = CGImageSourceGetType(source),
                          let ext = UTType(type as String)?.preferredFilenameExtension else { throw Failure.unavailable }
                    let photo = directory.appending(path: item.id).appendingPathExtension(ext)
                    try data.write(to: photo, options: [.atomic, .completeFileProtection])
                    urls.append(photo)
                }
                if item.asset.kind != .photo {
                    let film = try await movie(item)
                    defer { withExtendedLifetime(film) {} }
                    let url = directory.appending(path: item.id + ".mov")
                    if item.asset.kind == .live, let asset = film.asset as? AVURLAsset {
                        try FileManager.default.copyItem(at: asset.url, to: url)
                    } else {
                        guard let export = AVAssetExportSession(asset: film.asset, presetName: AVAssetExportPresetHighestQuality)
                        else { throw Failure.unavailable }
                        if let pick, pick.endMs > 0 {
                            export.timeRange = CMTimeRange(start: .ms(pick.startMs), end: .ms(pick.endMs))
                        }
                        try await export.export(to: url, as: .mov)
                    }
                    urls.append(url)
                }
            }
            try Task.checkCancellation()
            return SharedFiles(directory: directory, urls: urls)
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }
}
