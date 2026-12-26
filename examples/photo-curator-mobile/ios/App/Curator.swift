import SwiftUI
import Photos
import AVKit

@MainActor @Observable final class Curator {
    enum Sheet: String, Identifiable {
        case camera, pairing, dates, approve, connection, output, reassess
        var id: String { rawValue }
    }

    let media = Media()
    private(set) var connection: Connection?
    private(set) var reviews = [Review]()
    private(set) var offer: Catalog?
    private(set) var scan: Scan?
    private(set) var access = Access.photos()
    private(set) var loaded = false
    private(set) var active: String?
    private(set) var busy = false
    private(set) var pinFailures = 0
    private var store: LibraryStore?
    private var task: Task<Void, Never>?
    private var operation = UUID()
    var path = [String]()
    var sheet: Sheet?
    var notice: String?
    var shared: SharedFiles?
    var sceneActive = true
    var selected: Review? { reviews.first { $0.id == path.first } }

    init() {
        Temporary.clear()
        restore()
    }

    func restore() {
        do {
            connection = try Keychain.read()
            if let connection {
                let disk = try LibraryStore(scope: connection.scope)
                reviews = try disk.load()
                store = disk
            }
            loaded = true
        } catch {
            loaded = false
            notice = Failure.storage.localizedDescription
        }
    }

    func foreground() {
        sceneActive = true
        access = Access.photos()
        if !loaded { restore() }
    }

    func pause() {
        operation = UUID()
        task?.cancel()
        task = nil
        busy = false
        active = nil
    }

    func background() {
        sceneActive = false
        pause()
        offer = nil
        scan = nil
        if sheet == .approve || sheet == .pairing || sheet == .camera { sheet = nil }
    }

    private func perform(_ id: String? = nil, _ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        let ticket = UUID()
        operation = ticket
        active = id
        busy = true
        notice = nil
        task = Task {
            defer {
                if operation == ticket {
                    busy = false
                    active = nil
                    task = nil
                }
            }
            do {
                try Task.checkCancellation()
                try await work()
            } catch {
                guard operation == ticket, !Task.isCancelled else { return }
                if case Failure.http(401) = error, connection != nil {
                    do { try disconnect() } catch { notice = Failure.storage.localizedDescription; return }
                }
                if case Failure.pin = error { pinFailures += 1 }
                if let failure = error as? Failure { notice = failure.localizedDescription }
                else if error is DecodingError { notice = Failure.unsafe.localizedDescription }
                else { notice = Failure.unavailable.localizedDescription }
            }
        }
    }

    func scanCode(_ data: Data) {
        do {
            guard data.count <= 4096, connection == nil else { throw Failure.unsafe }
            let value = try Wire.decode(Scan.self, data)
            try value.check()
            if Fixture.active {
                guard value.mode == .fixture, try value.endpoint.checkedURL().host == "127.0.0.1"
                else { throw Failure.unsafe }
            }
            scan = value
            sheet = .pairing
        } catch {
            sheet = nil
            notice = (error as? Failure ?? .unsafe).localizedDescription
        }
    }

    func pair() {
        guard let scan, connection == nil else { return }
        sheet = nil
        self.scan = nil
        perform {
            let paired = try await Connection.pair(scan)
            try Task.checkCancellation()
            do {
                let disk = try LibraryStore(scope: paired.scope)
                try Keychain.save(paired)
                self.connection = paired
                self.store = disk
            } catch {
                try? await paired.api.remove()
                throw Failure.storage
            }
        }
    }

    private func disconnect() throws {
        try store?.clear()
        try Keychain.clear()
        path = []
        sheet = nil
        scan = nil
        offer = nil
        shared?.remove()
        shared = nil
        reviews = []
        connection = nil
        store = nil
        Temporary.clear()
    }

    func forget() {
        sheet = nil
        pause()
        perform { try self.disconnect() }
    }

    func revoke() {
        guard let connection else { return }
        sheet = nil
        pause()
        perform {
            try await connection.api.remove()
            try Task.checkCancellation()
            try self.disconnect()
        }
    }

    func prepare(_ dates: WeekendRange) {
        sheet = nil
        offer = nil
        perform {
            let catalog: Catalog
            if Fixture.active {
                catalog = try Fixture.load()
            } else {
                if Access.photos() == .ask {
                    _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
                }
                self.access = Access.photos()
                catalog = try await self.media.discover(dates)
            }
            try Task.checkCancellation()
            self.offer = catalog
            self.sheet = .approve
        }
    }

    private func save(_ list: [Review]) throws {
        guard let store else { throw Failure.storage }
        do { try store.save(list) } catch { throw Failure.storage }
        reviews = list
    }

    private func record(_ review: Review) throws {
        try Task.checkCancellation()
        var next = reviews
        if let index = next.firstIndex(where: { $0.id == review.id }) { next[index] = review }
        else { next.insert(review, at: 0) }
        try save(next)
    }

    func start(audio: Bool) {
        guard let catalog = offer, let connection, !busy else { return }
        sheet = nil
        offer = nil
        let review = Review(catalog: catalog, audio: audio)
        perform(review.id) {
            try self.record(review)
            self.path = [review.id]
            let next = try await connection.api.job(review.id, body: review.create)
            try await self.drive(review, next: next, connection: connection)
        }
    }

    func open(_ id: String) {
        guard !busy else { return }
        path = [id]
        refresh()
    }

    func refresh(continueWork: Bool = false, recreate: Bool = false) {
        guard let review = selected, let connection else { return }
        perform(review.id) {
            var current = review
            let snapshot: Job
            do {
                snapshot = try await connection.api.job(review.id)
            } catch Failure.http(404) where recreate && review.job == nil {
                snapshot = try await connection.api.job(review.id, body: review.create)
            }
            if continueWork {
                try await self.drive(current, next: snapshot, connection: connection)
            } else {
                try current.accept(snapshot, mode: connection.endpoint.mode)
                try self.record(current)
            }
        }
    }

    func act(_ action: Action) {
        guard let review = selected, let connection else { return }
        pause()
        perform(review.id) {
            var current = review
            var command = action
            let mode = connection.endpoint.mode
            let latest = try await connection.api.job(review.id)
            try current.accept(latest, mode: mode)
            try self.record(current)
            try command.checkRevision(latest.revision)
            if action.action == "available", let key = action.asset, let item = current.catalog[key] {
                let recovered = try await self.media.recovered(item)
                if item.asset.kind != .photo && item.asset.durationMs == 0 {
                    command.durationMs = recovered.durationMs
                }
                current.recovery = recovered
            }
            if let enabled = action.enabled { current.audioChange = enabled }
            try self.record(current)
            let next = try await connection.api.job(review.id, route: "/action", body: command)
            try await self.drive(current, next: next, connection: connection)
        }
    }

    private func drive(_ initial: Review, next: Job, connection: Connection) async throws {
        var review = initial
        var snapshot = next
        while true {
            try Task.checkCancellation()
            try review.accept(snapshot, mode: connection.endpoint.mode)
            try record(review)
            #if DEBUG && targetEnvironment(simulator)
            try review.recordFixtureReceipt(connection, pinFailures: pinFailures)
            // A repeatable window to interrupt a real transfer after its first server acknowledgement.
            if Fixture.active, initial.receipts.isEmpty, review.receipts.count == 1,
               ProcessInfo.processInfo.arguments.contains("-interrupt-window") {
                try await Task.sleep(for: .seconds(6))
            }
            #endif
            switch snapshot.status {
            case .reviewing:
                try await Task.sleep(for: .seconds(1))
                snapshot = try await connection.api.job(review.id)
            case .waiting:
                guard let request = snapshot.requests.first, let item = review.catalog[request.asset] else {
                    throw Failure.unsafe
                }
                let payload = try await media.evidence(request, from: item, audio: review.approvedAudio)
                try Task.checkCancellation()
                if !review.catalog.isFixture { _ = try item.localAsset() }
                let bytes = payload.reduce(0) { $0 + $1.count }
                review.inFlight = Receipt(request: request, bytes: bytes)
                try record(review)
                snapshot = try await connection.api.job(review.id, route: "/evidence",
                                                         body: Upload(request: request.id, data: payload))
            default: return
            }
        }
    }

    func delete() {
        guard let review = selected, let connection else { return }
        pause()
        perform {
            do { try await connection.api.remove(review.id) } catch Failure.http(404) {}
            try Task.checkCancellation()
            try self.save(self.reviews.filter { $0.id != review.id })
            self.path = []
        }
    }

    func shareReport() {
        guard let review = selected, let connection else { return }
        sheet = nil
        perform {
            let data = try await connection.api.send("/v1/jobs/" + review.id + "/export")
            let report = try review.report(data, mode: connection.endpoint.mode)
            try Task.checkCancellation()
            let directory = try Temporary.directory()
            let file = directory.appending(path: "Decisions.json")
            do {
                try report.write(to: file, options: [.atomic, .completeFileProtection])
                self.shared = SharedFiles(directory: directory, urls: [file])
            } catch {
                try? FileManager.default.removeItem(at: directory)
                throw Failure.storage
            }
        }
    }

    func deliver(favorite: Bool) {
        guard let review = selected, let job = review.job else { return }
        sheet = nil
        perform {
            let selection = try job.picks.map { pick -> (LocalItem, Decision?) in
                guard let item = review.catalog[pick.asset] else { throw Failure.missing }
                return (item, pick)
            }
            if favorite {
                try await self.media.favorite(selection.map(\.0))
                self.notice = "Your picks are marked as favorites in Photos."
            } else {
                let files = try await self.media.export(selection)
                if Task.isCancelled { files.remove(); return }
                self.shared = files
            }
        }
    }
}
