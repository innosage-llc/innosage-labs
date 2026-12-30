import SwiftUI
import Photos
import AVKit

@MainActor @Observable final class Curator {
    enum Sheet: String, Identifiable {
        case camera, pairing, dates, approve, connection, output, reassess, aiService
        var id: String { rawValue }
    }

    let media = Media()
    private(set) var connection: Connection?
    private(set) var serviceStatus: ServiceStatus?
    private(set) var serviceChecked = false
    var serviceBlocked: Bool {
        guard let endpoint = connection?.endpoint, endpoint.mode == .live else { return false }
        if !serviceChecked || connection?.budget == nil { return true }
        if endpoint.hosted {
            guard let status = serviceStatus, (try? status.validate(hosted: true)) != nil else { return true }
            return status.funding != .trial || !status.ready
        }
        return serviceStatus?.ready == false
    }
    var fundingLabel: String {
        if connection?.endpoint.hosted == true {
            return serviceChecked ? serviceStatus?.funding.label ?? "AI service unconfirmed" : "AI service unconfirmed"
        }
        return serviceStatus?.funding.label ?? "Server-managed OpenAI project"
    }
    private(set) var reviews = [Review]()
    private(set) var offer: Catalog?
    private(set) var returningID: String?
    private(set) var offerWarning: String?
    private(set) var offerRevision = UUID()
    var blockedByBalance: Bool {
        connection?.endpoint.mode == .live && connection?.budget?.canBegin == false
    }
    // Neither a stored review nor the pairing's cached limits grant AI access.
    // A cold launch or a material change in terms requires a new decision.
    private var grants = [String: Budget]()
    private(set) var scan: Scan?
    private(set) var access = Access.photos()
    private(set) var loaded = false
    private(set) var active: String?
    private(set) var busy = false
    private(set) var pinFailures = 0
    private var store: LibraryStore?
    private(set) var task: Task<Void, Never>?
    typealias JobRequest = @MainActor (API, String, Action?) async throws -> Job
    typealias CreateRequest = @MainActor (API, Create) async throws -> Job
    typealias EvidenceSample = @MainActor (Media, Request, LocalItem, Bool) async throws -> (observed: Request, data: [Data])
    typealias EvidenceRequest = @MainActor (API, String, Upload) async throws -> Job
    private let sampleEvidence: EvidenceSample
    private let uploadEvidence: EvidenceRequest
    private let createJob: CreateRequest
    private let requestJob: JobRequest
    private let bootstrap: @MainActor (Connection?) async throws -> Connection
    private(set) var verificationIssue: String?
    private(set) var deviceUnsupported = false
    private let persistConnection: @MainActor (Connection) throws -> Void
    private let requestService: @MainActor (API) async throws -> ServiceStatus?
    private let requestBudget: @MainActor (API) async throws -> Budget
    private let readConnection: () throws -> Connection?
    private var operation = UUID()
    var path = [String]()
    var sheet: Sheet? {
        didSet {
            if oldValue == .pairing && sheet != .pairing { scan = nil }
            if oldValue == .approve && sheet != .approve {
                offer = nil
                returningID = nil
                offerWarning = nil
            }
        }
    }
    var notice: String?
    var shared: SharedFiles?
    var exportIDs: Set<String>?
    var exportPicks: [Decision] {
        (selected?.job?.picks ?? []).filter { exportIDs?.contains($0.id) ?? true }
    }
    var sceneActive = true
    var selected: Review? { reviews.first { $0.id == path.first } }

    init(readConnection: @escaping () throws -> Connection? = DeviceAccess.read,
         bootstrap: @escaping @MainActor (Connection?) async throws -> Connection = DeviceAccess.bootstrap,
         persistConnection: @escaping @MainActor (Connection) throws -> Void = Keychain.save,
         requestService: @escaping @MainActor (API) async throws -> ServiceStatus? = { try await $0.service() },
         requestBudget: @escaping @MainActor (API) async throws -> Budget = { try await $0.budget() },
         sampleEvidence: @escaping EvidenceSample = { media, request, item, audio in
             try await media.sample(request, from: item, audio: audio)
         },
         uploadEvidence: @escaping EvidenceRequest = { api, id, upload in
             try await api.job(id, route: "/evidence", body: upload)
         },
         createJob: @escaping CreateRequest = { api, body in try await api.job(body.id, body: body) },
         requestJob: @escaping JobRequest = { api, id, action in
             if let action { return try await api.job(id, route: "/action", body: action) }
             return try await api.job(id)
         }) {
        self.sampleEvidence = sampleEvidence
        self.uploadEvidence = uploadEvidence
        self.bootstrap = bootstrap
        self.persistConnection = persistConnection
        self.requestService = requestService
        self.requestBudget = requestBudget
        self.readConnection = readConnection
        self.requestJob = requestJob
        self.createJob = createJob
        Temporary.clear()
        restore()
    }

    func restore() {
        do {
            grants.removeAll()
            serviceChecked = false
            serviceStatus = nil
            connection = try readConnection()
            connection?.budget = nil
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
        let returning = !sceneActive
        sceneActive = true
        access = Access.photos()
        if !loaded { restore() }
        if Endpoint.internalBuild && connection?.endpoint.hosted != false {
            // Dismissing a system permission sheet is not a new launch.
            if returning || (!serviceChecked && verificationIssue == nil) { verifyInstallation() }
        } else if connection?.endpoint.mode == .live { refreshService() }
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
        serviceChecked = false
        connection?.budget = nil
        grants.removeAll()
        pause()
        offer = nil
        scan = nil
        if sheet == .approve || sheet == .pairing || sheet == .camera || sheet == .aiService { sheet = nil }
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
                if (error as? Failure)?.ambiguousHostedResponse == true, connection?.endpoint.hosted == true {
                    // A held request and a lost response are indistinguishable.
                    // Never change funding, discard a review or retry the write.
                    // Require fresh limits and a renewed explicit grant before any more AI work.
                    serviceChecked = false
                    connection?.budget = nil
                    grants.removeAll()
                    if let id, reviews.contains(where: { $0.id == id }) {
                        notice = "AI is temporarily unavailable. Your review is saved on this iPhone. Check its status before continuing. No request is retried automatically."
                    } else {
                        notice = "The service is temporarily unavailable. The last request may have reached it. Check its status before trying again."
                    }
                    return
                }
                if case Failure.http(401) = error, connection?.endpoint.hosted == true {
                    serviceChecked = false
                    grants.removeAll()
                    serviceStatus = nil
                } else if case Failure.http(401) = error, connection != nil {
                    do { try disconnect() } catch { notice = Failure.storage.localizedDescription; return }
                }
                if case Failure.pin = error { pinFailures += 1 }
                if let failure = error as? Failure { notice = failure.description(hosted: connection?.endpoint.hosted ?? (Endpoint.hostedOrigin != nil)) }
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
        guard sheet == .pairing, sceneActive, let scan, connection == nil else { return }
        sheet = nil
        self.scan = nil
        perform {
            let paired = try await Connection.pair(scan)
            try Task.checkCancellation()
            do {
                let disk = try LibraryStore(scope: paired.scope)
                try self.persistConnection(paired)
                self.connection = paired
                self.store = disk
            } catch {
                try? await paired.api.remove()
                throw Failure.storage
            }
            if paired.endpoint.mode == .live { _ = try await self.currentBudget(paired) }
        }
    }

    func verifyInstallation() {
        guard sceneActive, loaded, !busy else { return }
        verificationIssue = nil
        deviceUnsupported = false
        serviceChecked = false
        perform {
            do {
                let saved = try self.readConnection()
                let phone = try await self.bootstrap(saved)
                try Task.checkCancellation()
                guard phone.endpoint.hosted, self.connection == nil || self.connection?.scope == phone.scope
                else { throw Failure.unsafe }
                if self.connection == nil {
                    let disk = try LibraryStore(scope: phone.scope)
                    self.reviews = try disk.load()
                    self.store = disk
                    self.connection = phone
                }
                _ = try await self.currentBudget(phone)
            } catch {
                try Task.checkCancellation()
                self.grants.removeAll()
                self.serviceChecked = false
                self.connection?.budget = nil
                if case Failure.registrationFailed = error {
                    self.verificationIssue = Failure.registrationFailed.localizedDescription
                } else if case Failure.unsupportedDevice = error {
                    self.deviceUnsupported = true
                    self.verificationIssue = Failure.unsupportedDevice.localizedDescription
                } else if case Failure.http(401) = error {
                    self.verificationIssue = Failure.http(401).description(hosted: true)
                } else {
                    self.verificationIssue = "Couldn’t verify access. Check your connection and try again. Your selection stays here."
                }
            }
        }
    }

    func requestPhotos() async {
        access = Access.photos(await PHPhotoLibrary.requestAuthorization(for: .readWrite))
    }

    func refreshService() {
        guard let phone = connection, phone.endpoint.mode == .live else { return }
        perform { _ = try await self.currentBudget(phone) }
    }

    func changeService(key: String? = nil, remove: Bool = false, funding: Funding? = nil) {
        guard let phone = connection, phone.endpoint.mode == .live, !phone.endpoint.hosted,
              serviceStatus?.supportsBYOK == true, funding != .trial,
              !busy, sceneActive else { return }
        grants.removeAll()
        serviceChecked = false
        perform {
            let result: ServiceStatus?
            if let key {
                guard self.reviews.isEmpty, Wire.ownKey(key) else { throw Failure.unsafe }
                result = try await phone.api.service("/v3/credentials", method: "POST", body: Credential(key: key))
            } else if remove {
                result = try await phone.api.service("/v3/credentials", method: "DELETE")
            } else if let funding {
                guard self.reviews.isEmpty else { throw Failure.unsafe }
                result = try await phone.api.service("/v3/funding", method: "POST", body: FundingSelection(funding: funding))
            } else { return }
            try Task.checkCancellation()
            guard self.connection?.scope == phone.scope, let result else { throw Failure.unsafe }
            self.serviceStatus = result
            _ = try await self.currentBudget(phone)
        }
    }

    private func disconnect() throws {
        try store?.clear()
        if connection?.endpoint.hosted == true {
            try DeviceAccess.clear()
            verificationIssue = "Access has been removed on this iPhone."
        } else {
            try Keychain.clear()
        }
        path = []
        sheet = nil
        scan = nil
        offer = nil
        shared?.remove()
        shared = nil
        reviews = []
        grants.removeAll()
        connection = nil
        serviceChecked = false
        serviceStatus = nil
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
            if let connection = self.connection, connection.endpoint.mode == .live {
                _ = try await self.currentBudget(connection)
            }
            try self.present(catalog)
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
        if let index = next.firstIndex(where: { $0.id == review.id }) {
            // A manually resumed upload must not overwrite the only receipt for a possible late commit.
            if let pending = next[index].inFlight, let submitted = review.inFlight, pending != submitted {
                throw Failure.unsafe
            }
            next[index] = review
        } else { next.insert(review, at: 0) }
        try save(next)
    }

    private func currentBudget(_ phone: Connection) async throws -> Budget {
        serviceChecked = false
        connection?.budget = nil
        do {
            let status = try await requestService(phone.api)
            try Task.checkCancellation()
            guard sceneActive, connection?.scope == phone.scope else { throw Failure.disconnected }
            if let status {
                try status.validate(hosted: phone.endpoint.hosted)
            } else if phone.endpoint.hosted { throw Failure.unsafe }
            if serviceStatus != status {
                grants.removeAll()
                offerRevision = UUID()
            }
            serviceStatus = status
            let terms = try await requestBudget(phone.api)
            try terms.validate(hosted: phone.endpoint.hosted)
            try Task.checkCancellation()
            guard sceneActive, connection?.scope == phone.scope else { throw Failure.disconnected }
            connection?.budget = terms
            serviceChecked = true
            return terms
        } catch {
            if connection?.scope == phone.scope, phone.endpoint.hosted {
                serviceStatus = nil
                offerRevision = UUID()
            }
            grants.removeAll()
            throw error
        }
    }

    private func authorized(_ review: Review, _ phone: Connection) async throws -> Bool {
        try Task.checkCancellation()
        guard phone.endpoint.mode == .live else { return true }
        let terms = try await currentBudget(phone)
        guard !serviceBlocked else { throw Failure.http(403) }
        if grants[review.id]?.sameLimits(as: terms) == true, terms.canBegin { return true }
        grants[review.id] = nil
        guard selected?.id == review.id, review.job == nil || !review.withdrawalPending else { return false }
        returningID = review.id
        offerRevision = UUID()
        offer = review.catalog
        sheet = .approve
        return false
    }

    func present(_ catalog: Catalog) throws {
        guard !catalog.items.isEmpty else { throw Failure.empty }
        guard catalog.items.contains(where: { $0.asset.available }) else { throw Failure.unavailable }
        guard sceneActive, let connection else { throw Failure.disconnected }
        guard !serviceBlocked else { throw Failure.http(403) }
        if connection.endpoint.mode == .live {
            guard let budget = connection.budget else { throw Failure.missingBudget }
            try budget.validate(hosted: connection.endpoint.hosted)
        }
        returningID = nil
        offerRevision = UUID()
        offer = catalog
        sheet = .approve
    }

    func refreshOffer() {
        guard sheet == .approve, let connection, connection.endpoint.mode == .live else { return }
        perform {
            _ = try await self.currentBudget(connection)
            self.offerRevision = UUID()
            self.offerWarning = nil
        }
    }

    // A create acknowledgement might be late. Keep the old setting solely
    // for snapshot validation and make the local opt-out durable immediately.
    func withdrawBeforeCreation() {
        guard var current = selected, current.job == nil, current.approvedAudio,
              !busy || active == current.id else { return }
        if busy { pause() }
        current.audioChange = false
        do { try record(current) } catch { notice = Failure.storage.localizedDescription }
    }

    private func create(_ review: Review, _ phone: Connection) async throws -> Job? {
        var body = review.create
        body.audio = review.approvedAudio
        do {
            return try await createJob(phone.api.allowing(grants[review.id]), body)
        } catch {
            try Task.checkCancellation()
            grants[review.id] = nil
            // Only an explicit refusal of *creation* rules out a host record.
            // On a lost response retain the ID and reconcile by GET first.
            guard case let Failure.http(code) = error, [403, 404, 429].contains(code) else { throw error }
            try save(reviews.filter { $0.id != review.id })
            path = []
            if phone.endpoint.hosted {
                serviceChecked = false
                grants.removeAll()
                throw error
            }
            try present(review.catalog)
            offerWarning = Failure.http(code).description(hosted: phone.endpoint.hosted)
            if phone.endpoint.mode == .live { _ = try await currentBudget(phone) }
            return nil
        }
    }

    func start(audio: Bool, allowAI: Bool, selection: Catalog? = nil) {
        let direct = selection != nil
        guard sceneActive, let catalog = selection ?? offer, let connection, !busy, !blockedByBalance, !serviceBlocked,
              direct ? (sheet == nil && connection.endpoint.hosted && !audio && (1...128).contains(catalog.items.count)) : sheet == .approve,
              connection.endpoint.mode == .fixture || (allowAI && connection.budget != nil) else { return }
        // Restoring permission never replays the interrupted command. In
        // particular a different crop, retry or comparison needs its own tap.
        if !direct, let returningID {
            guard let current = selected, current.id == returningID, let budget = connection.budget else { return }
            if current.job == nil, current.approvedAudio, !audio {
                withdrawBeforeCreation()
                guard selected?.withdrawalPending == true else { return }
            } else {
                guard current.job == nil || !current.withdrawalPending, audio == current.approvedAudio else { return }
            }
            grants[returningID] = budget
            sheet = nil
            return
        }
        let review = Review(catalog: catalog, audio: audio)
        let revision = offerRevision
        perform(review.id) {
            if connection.endpoint.mode == .live {
                let terms = try await self.currentBudget(connection)
                guard self.sheet == (direct ? nil : .approve), self.offerRevision == revision,
                      !self.serviceBlocked else { return }
                guard connection.budget?.sameLimits(as: terms) == true, terms.canBegin else {
                    self.offerRevision = UUID()
                    return
                }
                self.grants[review.id] = terms
            }
            self.sheet = nil
            try self.record(review)
            self.path = [review.id]
            guard let next = try await self.create(review, connection) else { return }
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
                snapshot = try await self.requestJob(connection.api, review.id, nil)
            } catch Failure.http(404) where review.job == nil {
                // A missing first acknowledgement is expected on open. Only
                // Check & continue may create the review under the original ID.
                guard continueWork && recreate else { return }
                guard try await self.authorized(review, connection),
                      let created = try await self.create(review, connection) else { return }
                snapshot = created
            }
            try current.accept(snapshot, mode: connection.endpoint.mode)
            try self.record(current)
            let mayCreate = recreate && review.job == nil
            if continueWork && (review.canContinue || mayCreate) && current.canContinue {
                guard try await self.authorized(current, connection) else { return }
                try await self.drive(current, next: snapshot, connection: connection)
            }
        }
    }

    func act(_ action: Action) {
        let withdrawing = action.action == "audio" && action.enabled == false
        guard var review = selected, let connection, review.permits(action),
              !busy || withdrawing || action.action == "cancel" else { return }
        pause()
        if withdrawing {
            // Save synchronously, including when the very first GET fails or the app is suspended.
            review.audioChange = false
            do { try record(review) } catch { notice = Failure.storage.localizedDescription; return }
        }
        perform(review.id) {
            var current = review
            var command = action
            let mode = connection.endpoint.mode
            let latest = try await self.requestJob(connection.api, review.id, nil)
            try current.accept(latest, mode: mode)
            try self.record(current)
            // A previous consent change may already have committed despite a lost response.
            if action.action == "audio", action.enabled == latest.audio { return }
            try command.checkRevision(latest.revision)
            guard current.permits(command) else { throw Failure.http(409) }
            if command.needsConsent {
                guard try await self.authorized(current, connection) else { return }
            }
            if action.action == "available", let key = action.asset, let item = current.catalog[key] {
                let recovered = try await self.media.recovered(item)
                if item.asset.kind != .photo && item.asset.durationMs == 0 {
                    command.durationMs = recovered.durationMs
                }
                current.recovery = recovered
                try self.record(current)
            } else if action.action == "audio", action.enabled == true {
                current.audioChange = true
                try self.record(current)
            }
            let api = command.needsConsent ? try connection.api.allowing(self.grants[review.id]) : connection.api
            let next = try await self.requestJob(api, review.id, command)
            if command.startsWork {
                try await self.drive(current, next: next, connection: connection)
            } else {
                // Changing consent, cancelling or correcting a pick never resumes a paused transfer.
                try current.accept(next, mode: mode)
                try self.record(current)
            }
        }
    }

    // Approval is bound to the displayed requests. A relaunch, refresh or changed crop needs a new tap.
    func sendDetails() {
        guard let current = selected, let connection, !current.pendingDetails.isEmpty else { return }
        perform(current.id) {
            let latest = try await self.requestJob(connection.api, current.id, nil)
            guard latest.revision == current.job?.revision,
                  latest.requests == current.job?.requests else { throw Failure.http(409) }
            guard try await self.authorized(current, connection) else { return }
            try await self.drive(current, next: latest, connection: connection, approved: current.pendingDetails)
        }
    }

    private func drive(_ initial: Review, next: Job, connection: Connection, approved: [Request] = []) async throws {
        var review = initial
        var snapshot = next
        var resubmission = initial.inFlight
        while true {
            try Task.checkCancellation()
            try review.accept(snapshot, mode: connection.endpoint.mode)
            try record(review)
            guard !review.withdrawalPending else { return }
            if let pending = review.inFlight {
                guard pending == resubmission, pending.request.id == snapshot.requests.first?.id else {
                    throw Failure.unsafe
                }
            }
            resubmission = nil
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
                guard review.pendingDetails.allSatisfy(approved.contains) else { return }
                guard let request = snapshot.requests.first, let item = review.catalog[request.asset] else {
                    throw Failure.unsafe
                }
                let (observed, payload) = try await sampleEvidence(media, request, item, review.approvedAudio)
                try Task.checkCancellation()
                guard try await authorized(review, connection) else { return }
                if !review.catalog.isFixture { _ = try item.localAsset() }
                let bytes = payload.reduce(0) { $0 + $1.count }
                review.inFlight = Receipt(request: observed, bytes: bytes)
                try record(review)
                let api = try connection.api.allowing(grants[review.id])
                snapshot = try await uploadEvidence(api, review.id, Upload(observed: observed, data: payload))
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
            self.grants[review.id] = nil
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
        let picks = exportPicks
        guard let review = selected, !picks.isEmpty else { return }
        sheet = nil
        perform {
            let selection = try picks.map { pick -> (LocalItem, Decision?) in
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
