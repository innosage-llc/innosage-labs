import XCTest
import Photos
@testable import Weekend

#if targetEnvironment(simulator)
final class LoopbackTests: XCTestCase {
    func testPinnedLifecycle() async throws {
        let file = Fixture.root.appending(path: "native-pair.json")
        guard Fixture.isProvisioned else { throw Failure.unsafe }
        let scan = try Wire.decode(Scan.self, Data(contentsOf: file))
        try FileManager.default.removeItem(at: file)
        guard scan.mode == .fixture, try scan.endpoint.checkedURL().host == "127.0.0.1" else {
            throw Failure.unsafe
        }
        var wrong = scan
        wrong.pin = String(repeating: "0", count: 64)
        do {
            _ = try await Connection.pair(wrong)
            XCTFail("A wrong certificate pin paired")
        } catch Failure.pin {}
        let phone = try await Connection.pair(scan)
        do {
            _ = try await Connection.pair(scan)
            XCTFail("A consumed code paired")
        } catch Failure.http(401) {}

        let catalog = try Fixture.load()
        let media = Media()
        var review = Review(catalog: Catalog(items: Array(catalog.items.prefix(11)), title: "Test"), audio: true)
        let api = phone.api
        let job = try await api.job(review.id, body: review.create)
        try review.accept(job, mode: .fixture)
        let initial = try XCTUnwrap(job.requests.first)
        _ = try await upload(initial, review: &review, media: media, api: api)
        let cancelled = try await api.job(review.id, route: "/action", body: Action(action: "cancel"))
        try review.accept(cancelled, mode: .fixture)
        XCTAssertEqual(cancelled.status, .cancelled)
        XCTAssertTrue(cancelled.requests.isEmpty)
        XCTAssertTrue(cancelled.resumeAllowed)
        XCTAssertFalse(cancelled.retryAllowed)
        XCTAssertFalse(cancelled.newWorkAllowed)
        var resumed = try JSONDecoder().decode(Review.self, from: JSONEncoder().encode(review))
        let resumedJob = try await api.job(review.id, route: "/action", body: Action(action: "resume"))
        try resumed.accept(resumedJob, mode: .fixture)
        XCTAssertFalse(resumedJob.requests.contains(initial))
        for _ in 0..<50 {
            guard let request = resumed.job?.requests.first else { break }
            _ = try await upload(request, review: &resumed, media: media, api: api)
        }
        XCTAssertEqual(resumed.job?.status, .complete)
        XCTAssertEqual(resumed.job?.reviewed, 11)
        XCTAssertEqual(resumed.job?.audioBytes, 64_000)
        let data = try await api.send("/v1/jobs/" + review.id + "/export")
        let report = try resumed.report(data, mode: .fixture)
        XCTAssertFalse(report.isEmpty)
        resumed.audioChange = false
        let off = try await api.job(review.id, route: "/action", body: Action(action: "audio", enabled: false))
        try resumed.accept(off, mode: .fixture)
        XCTAssertFalse(resumed.approvedAudio)
        let locked = try await api.job(review.id, route: "/action", body: Action(action: "lock", asset: "a001"))
        try resumed.accept(locked, mode: .fixture)
        XCTAssertTrue(locked.decisions.first?.locked == true)
        let reassessment = try await api.job(review.id, route: "/action",
                                             body: Action(action: "reassess", instruction: "Favor quiet moments."))
        try resumed.accept(reassessment, mode: .fixture)
        for _ in 0..<50 {
            guard let request = resumed.job?.requests.first else { break }
            XCTAssertNotEqual(request.kind, .audio)
            _ = try await upload(request, review: &resumed, media: media, api: api)
        }
        XCTAssertEqual(resumed.job?.status, .complete)
        XCTAssertEqual(resumed.job?.decisions.first, locked.decisions.first)
        try await checkOfflinePhotoDetails(phone, sample: review.catalog)
        try await checkWithdrawal(phone, catalog: review.catalog, media: media)
        try await checkChangedResubmission(phone, catalog: review.catalog)
        try await checkFinishWithGaps(phone, catalog: review.catalog, media: media)
        try await api.remove(review.id)
        do {
            _ = try await api.job(review.id)
            XCTFail("Deleted review was readable")
        } catch Failure.http(404) {}
        try await api.remove()
        do {
            _ = try await api.job(review.id)
            XCTFail("Revoked phone was accepted")
        } catch Failure.http(401) {}
    }

    @MainActor private func checkOfflinePhotoDetails(_ phone: Connection, sample: Catalog) async throws {
        // Only the first synthetic photo is local. Preserve the replay manifest's
        // times and types so its first batch requests a closer view of this photo.
        let data = try Data(contentsOf: XCTUnwrap(sample.items.first?.fileURL))
        let date = WeekendRange.last().start.addingTimeInterval(-86400 * 7)
        try await PHPhotoLibrary.shared().performChanges {
            let request = PHAssetCreationRequest.forAsset()
            request.creationDate = date
            request.addResource(with: .photo, data: data, options: nil)
        }
        let imported = try await Media().discover(WeekendRange(from: date, through: date))
        let local = try XCTUnwrap(imported.items.first?.localIdentifier)
        let items = sample.items.enumerated().map { index, item in
            var asset = item.asset
            asset.available = index == 0
            return LocalItem(asset: asset, localIdentifier: index == 0 ? local : nil)
        }
        let catalog = Catalog(items: items, title: "Photos")
        XCTAssertFalse(catalog.isFixture)
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        let app = Curator(readConnection: { phone })
        try app.present(catalog)
        app.start(audio: false, allowAI: false)
        await app.task?.value
        let review = try XCTUnwrap(app.selected)
        let pending = try XCTUnwrap(review.job)
        XCTAssertEqual(review.pendingDetails.map(\.kind), [.detail])
        XCTAssertEqual(review.receipts.values.map(\.request.kind), [.preview])
        XCTAssertGreaterThan(pending.bytes, 0)
        let restored = Curator(readConnection: { phone })
        restored.path = [review.id]
        restored.refresh(continueWork: true)
        await restored.task?.value
        var snapshot = try await phone.api.job(review.id)
        XCTAssertEqual(snapshot.bytes, pending.bytes)
        XCTAssertEqual(snapshot.requests, pending.requests)
        restored.act(Action(action: "cancel"))
        await restored.task?.value
        XCTAssertEqual(restored.selected?.job?.status, .cancelled)
        restored.act(Action(action: "resume"))
        await restored.task?.value
        let again = try XCTUnwrap(restored.selected?.job)
        XCTAssertFalse(restored.selected?.pendingDetails.isEmpty ?? true)
        XCTAssertNotEqual(again.requests, pending.requests)
        XCTAssertEqual(again.bytes, pending.bytes)
        _ = try await phone.api.job(review.id, route: "/action", body: Action(action: "cancel"))
        restored.sendDetails()
        await restored.task?.value
        XCTAssertEqual(restored.notice, Failure.http(409).localizedDescription)
        snapshot = try await phone.api.job(review.id)
        XCTAssertEqual(snapshot.bytes, pending.bytes)
        restored.refresh()
        await restored.task?.value
        restored.act(Action(action: "resume"))
        await restored.task?.value
        XCTAssertEqual(restored.selected?.job?.bytes, pending.bytes)
        restored.sendDetails()
        await restored.task?.value
        XCTAssertNil(restored.notice)
        let completed = try XCTUnwrap(restored.selected)
        XCTAssertEqual(completed.job?.status, .partial)
        XCTAssertEqual(completed.job?.reviewed, 1)
        XCTAssertEqual(completed.receipts.values.filter { $0.request.kind == .detail }.count, 1)
        XCTAssertGreaterThan(completed.job?.bytes ?? 0, pending.bytes)
        XCTAssertEqual(completed.job?.originals, 0)
        try await phone.api.remove(review.id)
    }

    @MainActor private func checkWithdrawal(_ phone: Connection, catalog: Catalog, media: Media) async throws {
        var review = Review(catalog: catalog, audio: true)
        let api = phone.api
        try review.accept(try await api.job(review.id, body: review.create), mode: .fixture)
        for _ in 0..<50 {
            guard let request = review.job?.requests.first else { break }
            _ = try await upload(request, review: &review, media: media, api: api)
            if request.kind == .audio { break }
        }
        let staged = try XCTUnwrap(review.job)
        XCTAssertEqual(staged.audioBytes, 64_000)
        XCTAssertEqual(staged.requests.first?.kind, .clip)
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        try disk.save([review])
        let withdraw = Action(action: "audio", enabled: false)
        var dropped = false
        let interrupted = Curator(readConnection: { phone }) { api, id, command in
            guard let command else { return try await api.job(id) }
            XCTAssertEqual(command, withdraw)
            dropped = true
            throw Failure.disconnected
        }
        interrupted.path = [review.id]
        interrupted.act(withdraw)
        await interrupted.task?.value
        XCTAssertTrue(dropped)
        XCTAssertEqual(try disk.load().first?.audioChange, false)

        let app = Curator(readConnection: { phone })
        app.open(review.id)
        await app.task?.value
        XCTAssertEqual(app.selected?.approvedAudio, false)
        XCTAssertEqual(app.selected?.job?.audio, true)
        app.refresh(continueWork: true)
        await app.task?.value
        let paused = try await api.job(review.id)
        XCTAssertEqual(paused.revision, staged.revision)
        XCTAssertEqual(paused.bytes, staged.bytes)
        XCTAssertEqual(paused.requests, staged.requests)

        app.act(withdraw)
        await app.task?.value
        XCTAssertNil(app.notice)
        XCTAssertNil(try disk.load().first?.audioChange)
        XCTAssertEqual(app.selected?.job?.audio, false)
        XCTAssertEqual(app.selected?.job?.bytes, staged.bytes, "Withdrawing is not consent to resume a transfer")
        app.refresh(continueWork: true)
        await app.task?.value
        let finished = try XCTUnwrap(app.selected?.job)
        XCTAssertEqual(finished.status, .complete)
        XCTAssertTrue(finished.newWorkAllowed)
        let sound = try XCTUnwrap(review.receipts.values.first { $0.request.kind == .audio })
        XCTAssertFalse(finished.decisions.flatMap(\.evidence).contains(sound.request.id))
        app.delete()
        await app.task?.value
        XCTAssertTrue(try disk.load().isEmpty)
    }

    @MainActor private func checkChangedResubmission(_ phone: Connection, catalog: Catalog) async throws {
        var review = Review(catalog: catalog, audio: false)
        let job = try await phone.api.job(review.id, body: review.create)
        try review.accept(job, mode: .fixture)
        let request = try XCTUnwrap(job.requests.first)
        // Re-rendering a preview will produce a different byte count from this interrupted upload.
        review.inFlight = Receipt(request: request, bytes: 1)
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        try disk.save([review])
        let app = Curator(readConnection: { phone })
        app.open(review.id)
        await app.task?.value
        app.refresh(continueWork: true)
        await app.task?.value
        XCTAssertEqual(app.notice, Failure.unsafe.localizedDescription)
        XCTAssertEqual(try disk.load().first?.inFlight, review.inFlight)
        let unchanged = try await phone.api.job(review.id)
        XCTAssertEqual(unchanged.bytes, 0)
        app.act(Action(action: "cancel"))
        await app.task?.value
        XCTAssertNil(app.selected?.inFlight)
        XCTAssertEqual(app.selected?.canResume, true)
        app.delete()
        await app.task?.value
        XCTAssertTrue(try disk.load().isEmpty)
    }

    @MainActor private func checkFinishWithGaps(_ phone: Connection, catalog: Catalog, media: Media) async throws {
        let api = phone.api
        var review = Review(catalog: catalog, audio: false)
        let job = try await api.job(review.id, body: review.create)
        try review.accept(job, mode: .fixture)
        for _ in 0..<30 {
            let request = try XCTUnwrap(review.job?.requests.first)
            if request.kind == .clip && request.asset == "a010" { break }
            _ = try await upload(request, review: &review, media: media, api: api)
        }
        XCTAssertEqual(review.job?.reviewed, 8)
        XCTAssertEqual(review.job?.requests.first?.kind, .clip)
        let cancelled = try await api.job(review.id, route: "/action", body: Action(action: "cancel"))
        try review.accept(cancelled, mode: .fixture)
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        try disk.save([review])
        let app = Curator(readConnection: { phone })
        app.path = [review.id]
        let finish = Action(action: "finish", revision: cancelled.revision)
        XCTAssertTrue(review.permits(finish))
        app.act(finish)
        await app.task?.value
        XCTAssertEqual(app.selected?.job?.status, .partial)
        XCTAssertEqual(app.selected?.job?.gaps.count, 3)
        XCTAssertEqual(app.selected?.canResume, false)
        app.act(.replace("a001", "a002"))
        await app.task?.value
        let saved = try XCTUnwrap(disk.load().first)
        XCTAssertTrue(saved.job?.picks.contains { $0.asset == "a002" && $0.locked } == true)
        let data = try await api.send("/v1/jobs/" + review.id + "/export")
        XCTAssertNoThrow(try saved.report(data, mode: .fixture))
        try await api.remove(review.id)
    }

    private func code(_ name: String) throws -> Scan {
        guard Fixture.isProvisioned else { throw Failure.unsafe }
        let file = Fixture.root.appending(path: name + ".json")
        let scan = try Wire.decode(Scan.self, Data(contentsOf: file))
        try FileManager.default.removeItem(at: file)
        guard scan.mode == .live, try scan.endpoint.checkedURL().host == "127.0.0.1" else { throw Failure.unsafe }
        return scan
    }

    @MainActor func testLegacyServiceKeepsControlsWithoutSendingMedia() async throws {
        // A fresh pairing to an old service must stop even when it exposes
        // the old v1 budget. Restored tokens still support safe controls.
        do {
            _ = try await Connection.pair(code("legacy-fresh"))
            XCTFail("Old host appeared compatible")
        } catch Failure.missingBudget {}
        let scan = try code("legacy")
        try scan.check()
        let response = try await API(endpoint: scan.endpoint).send("/v1/pair", method: "POST",
            body: Pair(origin: scan.origin, challenge: scan.challenge))
        let pairing = try Wire.decode(Paired.self, response)
        let phone = Connection(endpoint: scan.endpoint, token: pairing.token, scope: UUID())
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        let items = try Fixture.load().items
        var review = Review(catalog: Catalog(items: [items[0]], title: "Earlier"), audio: true)
        let old = try await phone.api.send("/v1/jobs", method: "POST", body: review.create)
        let initial = try Wire.decode(Job.self, old)
        try review.accept(initial, mode: .live)
        let existing = try await phone.api.send("/v1/budget")
        let limits = try Wire.decode(Budget.self, existing)
        let downgrade = Review(catalog: review.catalog, audio: false)
        do {
            _ = try await phone.api.allowing(limits).job(downgrade.id, body: downgrade.create)
            XCTFail("Downgraded service accepted a new live review")
        } catch Failure.http(404) {}
        do {
            _ = try await phone.api.job(downgrade.id)
            XCTFail("A rejected create left a job")
        } catch Failure.http(404) {}
        try disk.save([review])
        let app = Curator(readConnection: { phone })
        app.path = [review.id]
        app.refresh(continueWork: true)
        await app.task?.value
        XCTAssertEqual(app.notice, Failure.missingBudget.localizedDescription)
        XCTAssertNil(app.sheet)
        let unchanged = try await phone.api.job(review.id)
        XCTAssertEqual(unchanged.bytes, 0)
        XCTAssertEqual(initial.revision, unchanged.revision)
        app.act(Action(action: "audio", enabled: false))
        await app.task?.value
        XCTAssertEqual(app.selected?.job?.audio, false)
        app.act(Action(action: "cancel"))
        await app.task?.value
        XCTAssertEqual(app.selected?.job?.status, .cancelled)
        app.act(Action(action: "resume"))
        await app.task?.value
        XCTAssertEqual(app.notice, Failure.missingBudget.localizedDescription)
        let cancelled = try await phone.api.job(review.id)
        XCTAssertEqual(cancelled.status, .cancelled)
        XCTAssertEqual(cancelled.bytes, 0)
        try await phone.api.remove()
    }

    @MainActor func testWithdrawalAndCancelWhileAnotherReviewHoldsCredit() async throws {
        let phone = try await Connection.pair(code("hold"))
        let disk = try LibraryStore(scope: phone.scope)
        defer { try? disk.clear() }
        let items = try Fixture.load().items
        let media = Media()
        let api = try phone.api.allowing(phone.budget)
        var own = Review(catalog: Catalog(items: [items[0], items[5]], title: "Saved"), audio: true)
        try own.accept(try await api.job(own.id, body: own.create), mode: .live)
        for _ in 0..<100 {
            if own.job?.status == .reviewing {
                try await Task.sleep(for: .milliseconds(50))
                try own.accept(try await api.job(own.id), mode: .live)
            } else {
                let request = try XCTUnwrap(own.job?.requests.first)
                _ = try await upload(request, review: &own, media: media, api: api)
                if request.kind == .audio { break }
            }
        }
        XCTAssertEqual(own.job?.audioBytes, 32000)
        XCTAssertEqual(own.pendingDetails.count, 1)
        let before = try XCTUnwrap(own.job?.bytes)
        try disk.save([own])
        var other = Review(catalog: Catalog(items: [items[0]], title: "In progress"), audio: false)
        try other.accept(try await api.job(other.id, body: other.create), mode: .live)
        let start = try XCTUnwrap(other.job?.requests.first)
        // Move the balance after the last preflight GET and before POST.
        var rejected: String?
        let raced = Curator(readConnection: { phone }, createJob: { service, request in
            rejected = request.id
            let active = try await self.upload(start, review: &other, media: media, api: api)
            XCTAssertEqual(active.status, .reviewing)
            return try await service.job(request.id, body: request)
        })
        raced.refreshService()
        await raced.task?.value
        try raced.present(Catalog(items: [items[0]], title: "Held credit"))
        raced.start(audio: false, allowAI: true)
        await raced.task?.value
        let denied = try XCTUnwrap(rejected)
        XCTAssertTrue(raced.path.isEmpty && raced.blockedByBalance)
        XCTAssertEqual(raced.offer?.title, "Held credit")
        XCTAssertEqual(raced.reviews.map(\.id), [own.id])
        XCTAssertEqual(try disk.load().map(\.id), [own.id])
        do {
            _ = try await api.job(denied)
            XCTFail("Rejected creation left a job")
        } catch Failure.http(404) {}
        let budget = try await api.budget()
        XCTAssertLessThan(budget.remainingCents, budget.holdCents)
        let changed = Curator(readConnection: { phone })
        changed.refreshService()
        await changed.task?.value
        try changed.present(Catalog(items: [items[0]], title: "Another review"))
        changed.start(audio: false, allowAI: true)
        await changed.task?.value
        XCTAssertEqual(changed.offer?.items.count, 1)
        XCTAssertEqual(changed.sheet, .approve)
        XCTAssertEqual(changed.reviews.map(\.id), [own.id])
        XCTAssertEqual(try disk.load().map(\.id), [own.id])
        XCTAssertTrue(changed.path.isEmpty)
        let app = Curator(readConnection: { phone })
        app.path = [own.id]
        app.sendDetails()
        await app.task?.value
        XCTAssertTrue(app.blockedByBalance)
        XCTAssertEqual(app.sheet, .approve)
        app.start(audio: true, allowAI: true)
        XCTAssertNil(app.task)
        XCTAssertEqual(app.selected?.job?.bytes, before)
        XCTAssertNil(app.selected?.inFlight)
        app.sheet = nil
        app.act(Action(action: "audio", enabled: false))
        await app.task?.value
        XCTAssertNil(app.notice)
        XCTAssertNil(app.sheet)
        XCTAssertNil(app.selected?.audioChange)
        let withdrawn = try await api.job(own.id)
        XCTAssertFalse(withdrawn.audio)
        XCTAssertEqual(withdrawn.bytes, before)
        XCTAssertEqual(withdrawn.status, .waiting)
        app.act(Action(action: "cancel"))
        await app.task?.value
        XCTAssertNil(app.notice)
        let cancelled = try await api.job(own.id)
        XCTAssertEqual(cancelled.status, .cancelled)
        XCTAssertEqual(cancelled.bytes, before)
        XCTAssertTrue(cancelled.requests.isEmpty)
        let stillRunning = try await api.job(other.id)
        XCTAssertEqual(stillRunning.status, .reviewing)
        let current = try await api.budget()
        XCTAssertEqual(current.remainingCents, budget.remainingCents)
        try await api.remove()
        do {
            _ = try await api.job(own.id)
            XCTFail("A revoked pairing could still read the cancelled job")
        } catch Failure.http(401) {}
    }

    private func upload(_ request: Request, review: inout Review, media: Media, api: API) async throws -> Job {
        let item = try XCTUnwrap(review.catalog[request.asset])
        let (observed, data) = try await media.sample(request, from: item, audio: review.approvedAudio)
        review.inFlight = Receipt(request: observed, bytes: data.reduce(0) { $0 + $1.count })
        let next = try await api.job(review.id, route: "/evidence", body: Upload(observed: observed, data: data))
        try review.accept(next, mode: api.endpoint.mode)
        return next
    }
}
#endif
