import Foundation

struct Receipt: Codable {
    let request: Request
    let bytes: Int
}

struct Review: Codable, Identifiable {
    let id: String
    var catalog: Catalog
    var audio: Bool
    var job: Job?
    var receipts = [String: Receipt]()
    // Persist immediately before submitting. A lost response must not cause a blind retry.
    var inFlight: Receipt?
    var audioChange: Bool?
    var recovery: Asset?

    init(catalog: Catalog, audio: Bool, id: String = UUID().uuidString.lowercased()) {
        self.id = id
        self.catalog = catalog
        self.audio = audio
    }

    var create: Create { Create(id: id, audio: audio, assets: catalog.items.map(\.asset)) }
    var approvedAudio: Bool { audio && audioChange != false }

    mutating func accept(_ next: Job, mode: Mode) throws {
        var proposed = self
        if let audioChange, audioChange == next.audio {
            proposed.audio = audioChange
            proposed.audioChange = nil
        }
        if let recovery, let index = catalog.items.firstIndex(where: { $0.id == recovery.id }),
           next.assets.contains(recovery) {
            proposed.catalog.items[index].asset = recovery
            proposed.recovery = nil
        }
        try next.validate(proposed.create, mode: mode, revision: job?.revision ?? 0)
        let priorBytes = job?.bytes ?? 0
        if let inFlight, next.bytes > priorBytes {
            guard next.bytes - priorBytes == inFlight.bytes,
                  !next.requests.contains(where: { $0.id == inFlight.request.id }),
                  receipts[inFlight.request.id] == nil else { throw Failure.unsafe }
            proposed.receipts[inFlight.request.id] = inFlight
        } else if next.bytes != priorBytes { throw Failure.unsafe }
        proposed.inFlight = nil
        guard proposed.receipts.values.filter({ $0.request.kind == .audio }).reduce(0, { $0 + $1.bytes }) == next.audioBytes,
              next.requests.allSatisfy({ proposed.receipts[$0.id] == nil }) else { throw Failure.unsafe }
        for decision in next.decisions {
            let evidence = try decision.evidence.map { key -> Request in
                guard let r = proposed.receipts[key]?.request, r.asset == decision.asset else { throw Failure.unsafe }
                return r
            }
            guard let kind = proposed.catalog[decision.asset]?.asset.kind else { throw Failure.unsafe }
            if kind != .video && !evidence.contains(where: { $0.kind == .preview }) { throw Failure.unsafe }
            if kind != .photo {
                let frames = evidence.filter { [.clip, .frames].contains($0.kind) }.flatMap(\.timesMs)
                guard Set(frames).count >= 3 else { throw Failure.unsafe }
                if decision.endMs > 0 {
                    let inside = frames.filter { (decision.startMs..<decision.endMs).contains($0) }
                    guard Set(inside).count >= 3 else { throw Failure.unsafe }
                }
            }
        }
        proposed.job = next
        self = proposed
    }

    func report(_ data: Data, mode: Mode) throws -> Data {
        guard var report = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rawMap = report.removeValue(forKey: "evidenceMap") as? [String: Any] else { throw Failure.unsafe }
        let map = try Wire.decode([String: Request].self, JSONSerialization.data(withJSONObject: rawMap))
        let snapshot = try Wire.decode(Job.self, JSONSerialization.data(withJSONObject: report))
        var check = self
        try check.accept(snapshot, mode: mode)
        guard Set(map.keys) == Set(snapshot.decisions.flatMap(\.evidence)),
              map.allSatisfy({ receipts[$0.key]?.request == $0.value }) else { throw Failure.unsafe }
        report["evidenceMap"] = rawMap
        return try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
    }

    #if DEBUG && targetEnvironment(simulator)
    func recordFixtureReceipt(_ connection: Connection, pinFailures: Int) throws {
        guard Fixture.active, catalog.isFixture, connection.endpoint.mode == .fixture,
              try connection.endpoint.checkedURL().host == "127.0.0.1", let job, job.status == .complete else { return }
        let file = Fixture.root.appending(path: "receipt.json")
        guard !FileManager.default.fileExists(atPath: file.path) else { return }
        let videos = job.picks.filter { catalog[$0.id]?.asset.kind == .video }
        let ranges = Dictionary(uniqueKeysWithValues: videos.map { ($0.id, [$0.startMs, $0.endMs]) })
        let members = Dictionary(grouping: job.decisions, by: \.event).values
            .map { $0.map(\.asset).sorted() }
            .sorted { $0.lexicographicallyPrecedes($1) }
        let counts = Dictionary(grouping: receipts.values, by: { $0.request.kind.rawValue }).mapValues(\.count)
        let record: [String: Any] = [
            "destination": "127.0.0.1", "provider": job.provider, "pinFailures": pinFailures,
            "items": job.assets.count, "reviewed": job.reviewed, "postedBytes": receipts.values.reduce(0) { $0 + $1.bytes },
            "receivedBytes": job.bytes, "audioBytes": job.audioBytes, "originals": job.originals,
            "counts": counts, "elapsedMs": job.usage.elapsedMs, "usageUSD": job.usage.usd,
            "photos": job.picks.filter { catalog[$0.id]?.asset.kind != .video }.map(\.id),
            "videos": videos.map(\.id), "highlights": ranges,
            "eventCount": members.count, "eventMembers": members,
            "sceneCount": Set(job.decisions.map { [$0.event, $0.scene] }).count
        ]
        try JSONSerialization.data(withJSONObject: record).write(to: file, options: [.atomic, .completeFileProtection])
    }
    #endif
}

struct LibraryStore {
    let file: URL
    init(scope: UUID) throws {
        var root = URL.applicationSupportDirectory.appending(path: "Weekend", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try root.setResourceValues(values)
        file = root.appending(path: scope.uuidString).appendingPathExtension("json")
    }
    func load() throws -> [Review] {
        guard FileManager.default.fileExists(atPath: file.path) else { return [] }
        return try JSONDecoder().decode([Review].self, from: Data(contentsOf: file))
    }
    func save(_ reviews: [Review]) throws {
        try JSONEncoder().encode(reviews).write(to: file, options: [.atomic, .completeFileProtection])
    }
    func clear() throws {
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
    }
}
