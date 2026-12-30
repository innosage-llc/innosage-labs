import Foundation
import Photos
import AVFoundation

enum Access {
    case ask, blocked, limited, full

    static func photos(_ status: PHAuthorizationStatus = PHPhotoLibrary.authorizationStatus(for: .readWrite)) -> Self {
        switch status {
        case .authorized: .full
        case .limited: .limited
        case .notDetermined: .ask
        default: .blocked
        }
    }

    static func camera(_ status: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)) -> Self {
        switch status {
        case .authorized: .full
        case .notDetermined: .ask
        default: .blocked
        }
    }
}

struct WeekendRange: Codable {
    let start, end: Date
    let calendar: Calendar

    init(from: Date, through: Date, calendar: Calendar = .current) {
        self.calendar = calendar
        start = calendar.startOfDay(for: from)
        end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: through))!
    }

    /// Last *finished* Saturday and Sunday. Use local days, including DST changes.
    static func last(before date: Date = Date(), calendar: Calendar = .current) -> Self {
        let today = calendar.startOfDay(for: date)
        let daysSinceMonday = (calendar.component(.weekday, from: today) + 5) % 7
        let saturday = calendar.date(byAdding: .day, value: -(daysSinceMonday + 2), to: today)!
        return WeekendRange(from: saturday, through: calendar.date(byAdding: .day, value: 1, to: saturday)!,
                            calendar: calendar)
    }

    func includes(_ date: Date) -> Bool { start <= date && date < end }
    var lastDay: Date { calendar.date(byAdding: .day, value: -1, to: end)! }
    var title: String {
        let style = Date.FormatStyle(date: .abbreviated, time: .omitted, calendar: calendar, timeZone: calendar.timeZone)
        return start == lastDay ? start.formatted(style) : "\(start.formatted(style)) – \(lastDay.formatted(style))"
    }
}

/// Only Asset can enter Create. Never encode LocalItem for an API call.
struct LocalItem: Codable, Identifiable {
    var asset: Asset
    var localIdentifier: String?
    var file, motion: String?
    var id: String { asset.id }

    func localAsset() throws -> PHAsset {
        guard let localIdentifier, [.full, .limited].contains(Access.photos()),
              let object = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject
        else { throw Failure.blocked }
        return object
    }

    var fileURL: URL? { file.flatMap(Fixture.url) }
    var motionURL: URL? { motion.flatMap(Fixture.url) }
}

struct Catalog: Codable {
    var items: [LocalItem]
    let title: String
    var isFixture: Bool { items.first?.file != nil }
    func selecting(_ ids: Set<String>) -> Catalog {
        var selection = items.filter { ids.contains($0.id) && $0.asset.available }
        for index in selection.indices {
            selection[index].asset.id = String(format: "a%03d", index + 1)
        }
        return Catalog(items: selection, title: title)
    }
    subscript(_ id: String) -> LocalItem? { items.first { $0.id == id } }
}

enum Fixture {
    static var root: URL { URL.documentsDirectory.appending(path: "WeekendFixture", directoryHint: .isDirectory) }
    static var isProvisioned: Bool {
        #if DEBUG && targetEnvironment(simulator)
        FileManager.default.fileExists(atPath: root.appending(path: "manifest.json").path)
        #else
        false
        #endif
    }
    static var hosted: Bool {
        #if DEBUG && targetEnvironment(simulator)
        ProcessInfo.processInfo.arguments.contains("-hosted-review-fixture")
        #else
        false
        #endif
    }
    static var active: Bool {
        #if DEBUG && targetEnvironment(simulator)
        isProvisioned && (hosted || ProcessInfo.processInfo.arguments.contains("-weekend-fixture") ||
            FileManager.default.fileExists(atPath: root.appending(path: "interactive").path))
        #else
        false
        #endif
    }

    static func url(_ name: String) -> URL? {
        guard isProvisioned, Wire.opaque(name), !name.hasPrefix("."), !name.contains(".."),
              ["mov","jpg","mp4"].contains((name as NSString).pathExtension.lowercased()) else { return nil }
        return root.appending(path: name)
    }

    static func load() throws -> Catalog {
        guard isProvisioned else { throw Failure.unsafe }
        struct Record: Decodable {
            let file: String
            let motion: String?
            let asset: Asset
            enum CodingKeys: CodingKey { case file, motion }
            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                file = try c.decode(String.self, forKey: .file)
                motion = try c.decodeIfPresent(String.self, forKey: .motion)
                asset = try Asset(from: decoder)
            }
        }
        let rows = try JSONDecoder().decode([Record].self, from: Data(contentsOf: root.appending(path: "manifest.json")))
        let items = try rows.enumerated().map { index, row in
            guard row.asset.id == String(format: "a%03d", index + 1), url(row.file) != nil,
                  row.motion == nil || row.motion.flatMap(url) != nil else { throw Failure.unsafe }
            return LocalItem(asset: row.asset, file: row.file, motion: row.motion)
        }
        return Catalog(items: items, title: "Sunny Park")
    }
}

actor Media {
    func discover(_ dates: WeekendRange) async throws -> Catalog {
        guard [.limited, .full].contains(Access.photos()) else { throw Failure.blocked }
        guard let days = dates.calendar.dateComponents([.day], from: dates.start, to: dates.end).day,
              (1...31).contains(days) else { throw Failure.tooMany }
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
        options.predicate = NSPredicate(format: "creationDate >= %@ AND creationDate < %@ AND (mediaType == %d OR mediaType == %d)",
                                        dates.start as NSDate, dates.end as NSDate,
                                        PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
        options.includeAllBurstAssets = true
        options.fetchLimit = 129
        let result = PHAsset.fetchAssets(with: options)
        guard result.count > 0 else { throw Failure.empty }
        guard result.count <= 128 else { throw Failure.tooMany }
        var items = [LocalItem]()
        for index in 0..<result.count {
            try Task.checkCancellation()
            let object = result.object(at: index)
            guard let date = object.creationDate, dates.includes(date) else { throw Failure.unsafe }
            let dateParts = dates.calendar.dateComponents([.hour, .minute], from: date)
            let day = dates.calendar.dateComponents([.day], from: dates.start,
                                                     to: dates.calendar.startOfDay(for: date)).day!
            let kind: Asset.Kind = object.mediaType == .video ? .video :
                object.mediaSubtypes.contains(.photoLive) ? .live : .photo
            var duration = kind == .photo ? 0 : Int((object.duration * 1000).rounded(.down))
            var available = true
            do {
                if kind != .video { _ = try await Self.imageData(object) }
                if kind != .photo {
                    let movie = try await Self.motion(object, kind: kind)
                    let length = try await movie.asset.load(.duration)
                    guard length.seconds.isFinite, length.seconds > 0 else { throw Failure.unavailable }
                    duration = Int((length.seconds * 1000).rounded(.down))
                    withExtendedLifetime(movie) {}
                }
            } catch {
                available = false
            }
            // A cloud-only Live Photo can lack even a local duration. Do not invent timestamps.
            if kind != .photo && duration <= 0 { available = false; duration = 0 }
            let asset = Asset(id: String(format: "a%03d", index + 1), kind: kind, durationMs: duration,
                              day: day, minute: dateParts.hour! * 60 + dateParts.minute!, available: available)
            items.append(LocalItem(asset: asset, localIdentifier: object.localIdentifier))
        }
        return Catalog(items: items, title: dates.title)
    }

    static func imageData(_ object: PHAsset) async throws -> Data {
        let options = PHImageRequestOptions()
        options.isNetworkAccessAllowed = false
        options.deliveryMode = .highQualityFormat
        options.version = .current
        return try await withCheckedThrowingContinuation { continuation in
            PHImageManager.default().requestImageDataAndOrientation(for: object, options: options) { data, _, _, _ in
                guard let data else { return continuation.resume(throwing: Failure.unavailable) }
                continuation.resume(returning: data)
            }
        }
    }

    static func motion(_ object: PHAsset, kind: Asset.Kind) async throws -> Movie {
        if kind == .live {
            let files = PHAssetResource.assetResources(for: object)
            guard let pair = files.first(where: { $0.type == .fullSizePairedVideo }) ??
                    files.first(where: { $0.type == .pairedVideo }) else { throw Failure.unavailable }
            let options = PHAssetResourceRequestOptions()
            options.isNetworkAccessAllowed = false
            let url = try Temporary.directory().appending(path: "motion.mov")
            do {
                try await PHAssetResourceManager.default().writeData(for: pair, toFile: url, options: options)
                return Movie(AVURLAsset(url: url), temporary: url.deletingLastPathComponent())
            } catch {
                try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
                throw Failure.unavailable
            }
        }
        let options = PHVideoRequestOptions()
        options.isNetworkAccessAllowed = false
        options.deliveryMode = .highQualityFormat
        return try await withCheckedThrowingContinuation { continuation in
            PHImageManager.default().requestAVAsset(forVideo: object, options: options) { asset, _, _ in
                guard let asset else { return continuation.resume(throwing: Failure.unavailable) }
                continuation.resume(returning: Movie(asset))
            }
        }
    }

    func movie(_ item: LocalItem) async throws -> Movie {
        if let url = item.motionURL ?? item.fileURL { return Movie(AVURLAsset(url: url)) }
        return try await Self.motion(item.localAsset(), kind: item.asset.kind)
    }

    func still(_ item: LocalItem) async throws -> Data {
        if let url = item.fileURL { return try Data(contentsOf: url) }
        return try await Self.imageData(item.localAsset())
    }

    func recovered(_ item: LocalItem) async throws -> Asset {
        var asset = item.asset
        if item.asset.kind != .video { _ = try await still(item) }
        if item.asset.kind != .photo {
            let source = try await movie(item)
            let length = try await source.asset.load(.duration)
            guard length.seconds.isFinite, length.seconds * 1000 >= Double(item.asset.durationMs) else {
                throw Failure.missing
            }
            if asset.durationMs == 0 { asset.durationMs = Int((length.seconds * 1000).rounded(.down)) }
            guard asset.durationMs >= 3 else { throw Failure.unavailable }
            withExtendedLifetime(source) {}
        }
        asset.available = true
        return asset
    }

    func favorite(_ items: [LocalItem]) async throws {
        guard !items.isEmpty else { throw Failure.empty }
        let objects = try items.map { try $0.localAsset() }
        try await PHPhotoLibrary.shared().performChanges {
            for object in objects where !object.isFavorite {
                PHAssetChangeRequest(for: object).isFavorite = true
            }
        }
    }
}

final class Movie {
    let asset: AVAsset
    private let temporary: URL?
    init(_ asset: AVAsset, temporary: URL? = nil) {
        self.asset = asset
        self.temporary = temporary
    }
    deinit { if let temporary { try? FileManager.default.removeItem(at: temporary) } }
}

enum Temporary {
    static let root = URL.temporaryDirectory.appending(path: "WeekendMedia", directoryHint: .isDirectory)
    static func directory() throws -> URL {
        let url = root.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        return url
    }
    static func clear() { try? FileManager.default.removeItem(at: root) }
}
