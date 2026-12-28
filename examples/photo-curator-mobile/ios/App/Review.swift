import Foundation

struct Receipt: Codable, Equatable {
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
    // The last confirmed setting still validates server snapshots while withdrawal is pending.
    var withdrawalPending: Bool { audioChange == false }
    var approvedAudio: Bool { audio && !withdrawalPending }
    var pendingDetails: [Request] {
        guard let job, job.mode == .live || !catalog.isFixture, job.status == .waiting, !withdrawalPending else { return [] }
        return job.requests.filter { $0.kind == .detail }
    }
    var canContinue: Bool { !withdrawalPending && job?.running == true }
    var canCorrect: Bool { job?.status == .complete || job?.status == .partial }
    var canStartWork: Bool { canCorrect && !withdrawalPending && job?.newWorkAllowed == true }
    var canReassess: Bool { canStartWork && job?.decisions.contains { !$0.locked } == true }
    var needsLibraryStatus: Bool { withdrawalPending || job?.status != .complete }

    func hasRoomForWinner(in names: Set<String>) -> Bool {
        guard let job else { return false }
        return job.picks.filter { !names.contains($0.id) && catalog[$0.id]?.asset.kind != .video }.count < 9
    }

    /// Compute membership before filtering so even one matching take
    /// has its group. The detail screen still offers the other takes.
    func similarGroups(matching hits: [Decision]) -> [[Decision]] {
        let photos = (job?.decisions ?? []).filter { catalog[$0.id]?.asset.kind != .video }
        let names = Set(hits.map(\.id))
        let groups = Dictionary(grouping: photos) { [$0.event, $0.scene] }
        return photos.compactMap { photo in
            guard let group = groups[[photo.event, photo.scene]], group.count > 1,
                  group.first?.id == photo.id, group.contains(where: { !$0.pick }) else { return nil }
            let visible = group.filter { names.contains($0.id) }
            return visible.isEmpty ? nil : visible
        }
    }

    var canRetry: Bool {
        !withdrawalPending && job?.retryAllowed == true && (job?.status == .failed || job?.status == .cancelled)
    }
    var canResume: Bool {
        !withdrawalPending && job?.resumeAllowed == true && job?.status == .cancelled
    }

    func permits(_ action: Action) -> Bool {
        guard let job else { return false }
        switch action.action {
        case "cancel": return job.running || job.status == .failed
        case "finish": return job.status == .cancelled && !job.decisions.isEmpty
        case "resume": return canResume
        case "retry": return canRetry
        case "reassess": return canReassess
        case "compare":
            guard canReassess, job.mode == .live, let names = action.assets,
                  (2...8).contains(names.count), Set(names).count == names.count,
                  job.revision == action.revision, hasRoomForWinner(in: Set(names)) else { return false }
            return names.allSatisfy { name in
                catalog[name]?.asset.kind == .photo &&
                    job.decisions.contains { $0.id == name && !$0.locked }
            }
        case "available":
            return canStartWork && job.assets.contains { $0.id == action.asset && !$0.available }
        case "lock", "unlock", "replace": return canCorrect
        case "keep", "exclude":
            guard canCorrect, job.revision == action.revision,
                  let pick = job.decisions.first(where: { $0.id == action.asset }),
                  !pick.locked, pick.pick == (action.action == "exclude") else { return false }
            return pick.pick || catalog[pick.id]?.asset.kind == .video ||
                job.picks.filter { catalog[$0.id]?.asset.kind != .video }.count < 9
        case "audio":
            guard let enabled = action.enabled, enabled != job.audio else { return false }
            return !enabled || (!withdrawalPending && job.status != .reviewing)
        default: return false
        }
    }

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
        // A GET can overtake the upload. Keep its receipt while that ID is still pending.
        // A retired ID with no byte increase was invalidated (e.g. by cancellation).
        if let inFlight, !next.requests.contains(where: { $0.id == inFlight.request.id }) {
            if next.bytes != priorBytes {
                guard inFlight.bytes > 0, next.bytes - priorBytes == inFlight.bytes,
                      receipts[inFlight.request.id] == nil else { throw Failure.unsafe }
                proposed.receipts[inFlight.request.id] = inFlight
            }
            proposed.inFlight = nil
        } else if next.bytes != priorBytes { throw Failure.unsafe }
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
                guard evidence.contains(where: { $0.supports(start: decision.startMs, end: decision.endMs) })
                else { throw Failure.unsafe }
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
