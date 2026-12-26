import XCTest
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

    private func upload(_ request: Request, review: inout Review, media: Media, api: API) async throws -> Job {
        let item = try XCTUnwrap(review.catalog[request.asset])
        let (observed, data) = try await media.sample(request, from: item, audio: review.approvedAudio)
        review.inFlight = Receipt(request: observed, bytes: data.reduce(0) { $0 + $1.count })
        let next = try await api.job(review.id, route: "/evidence", body: Upload(observed: observed, data: data))
        try review.accept(next, mode: .fixture)
        return next
    }
}
#endif
