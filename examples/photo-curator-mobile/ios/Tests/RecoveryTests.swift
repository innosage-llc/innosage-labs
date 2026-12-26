import XCTest
@testable import Weekend

final class RecoveryTests: XCTestCase {
    private func sample() throws -> Job {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "v1", withExtension: "json"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try Wire.decode(Job.self, JSONSerialization.data(withJSONObject: XCTUnwrap(object["job"])))
    }

    private func snapshot(_ base: Job, _ status: Job.Status, retry: Bool = false, resume: Bool = false,
                          newWork: Bool = false, audio: Bool = false, extraBytes: Int = 0,
                          soundBytes: Int = 0, missing: Bool = false) -> Job {
        var assets = base.assets
        if missing { assets[1].available = false }
        return Job(id: base.id, audio: audio, assets: assets, status: status, retryAllowed: retry,
            resumeAllowed: resume, newWorkAllowed: newWork, mode: base.mode, provider: base.provider,
            reviewed: base.reviewed, revision: base.revision + 1, requests: status == .waiting ? base.requests : [],
            decisions: base.decisions, bytes: base.bytes + extraBytes + soundBytes,
            originals: 0, audioBytes: base.audioBytes + soundBytes,
            usage: base.usage, message: "Recovery test")
    }

    private func saved(_ job: Job) throws -> Review {
        let catalog = Catalog(items: job.assets.map { LocalItem(asset: $0) }, title: "Recovery")
        var review = Review(catalog: catalog, audio: job.audio, id: job.id)
        let preview = Request(id: "r001", asset: "a001", kind: .preview, timesMs: [], startMs: 0, endMs: 0)
        review.inFlight = Receipt(request: preview, bytes: job.bytes)
        try review.accept(job, mode: .fixture)
        return review
    }

    private var phone: Connection {
        let endpoint = Endpoint(origin: "https://127.0.0.1:1", pin: String(repeating: "0", count: 64), mode: .fixture)
        return Connection(endpoint: endpoint, token: "fixture", scope: UUID())
    }

    func testInterruptedUploadAndInvalidEvidence() throws {
        let job = try sample()
        let catalog = Catalog(items: job.assets.map { LocalItem(asset: $0) }, title: "Recovery")
        var review = Review(catalog: catalog, audio: false, id: job.id)
        XCTAssertThrowsError(try review.accept(job, mode: .fixture))
        let wrong = Request(id: "r001", asset: "a002", kind: .frames, timesMs: [0, 20, 40], startMs: 0, endMs: 0)
        review.inFlight = Receipt(request: wrong, bytes: 4914)
        XCTAssertThrowsError(try review.accept(job, mode: .fixture))
        let right = Request(id: "r001", asset: "a001", kind: .preview, timesMs: [], startMs: 0, endMs: 0)
        review = Review(catalog: catalog, audio: false, id: job.id)
        review.inFlight = Receipt(request: right, bytes: 4914)
        var resumed = try JSONDecoder().decode(Review.self, from: JSONEncoder().encode(review))
        try resumed.accept(job, mode: .fixture)
        try resumed.accept(job, mode: .fixture)
        XCTAssertNil(resumed.inFlight)
        XCTAssertEqual(resumed.receipts.count, 1)
        XCTAssertEqual(resumed.receipts["r001"]?.request, right)
        resumed.inFlight = Receipt(request: job.requests[0], bytes: 4914)
        try resumed.accept(job, mode: .fixture)
        XCTAssertEqual(resumed.receipts.count, 1)
        XCTAssertEqual(resumed.job?.requests.count, 1)
        XCTAssertEqual(resumed.inFlight?.request.id, job.requests[0].id)

        // A refresh overtook the POST. A later GET contains its commit, even after relaunch.
        let disk = try LibraryStore(scope: UUID())
        defer { try? disk.clear() }
        try disk.save([resumed])
        var reopened = try XCTUnwrap(disk.load().first)
        XCTAssertThrowsError(try reopened.accept(snapshot(job, .reviewing, extraBytes: 1), mode: .fixture))
        let committed = snapshot(job, .reviewing, extraBytes: 4914)
        try reopened.accept(committed, mode: .fixture)
        try reopened.accept(committed, mode: .fixture)
        XCTAssertNil(reopened.inFlight)
        XCTAssertEqual(reopened.receipts.count, 2)
        XCTAssertEqual(reopened.receipts[job.requests[0].id]?.bytes, 4914)

        // Cancellation retired the unaccepted request without increasing the byte count.
        try resumed.accept(snapshot(job, .cancelled, resume: true), mode: .fixture)
        XCTAssertNil(resumed.inFlight)
        XCTAssertEqual(resumed.receipts.count, 1)
    }

    @MainActor func testWithdrawalSurvivesDroppedGETAndBlocksRetryUntilConfirmed() async throws {
        let connection = phone
        let disk = try LibraryStore(scope: connection.scope)
        defer { try? disk.clear() }
        let waiting = snapshot(try sample(), .waiting, audio: true)
        var staged = try saved(waiting)
        let sound = Request(id: "sound", asset: "a002", kind: .audio, timesMs: [], startMs: 0, endMs: 1000)
        staged.inFlight = Receipt(request: sound, bytes: 32_000)
        let failed = snapshot(waiting, .failed, retry: true, audio: true, soundBytes: 32_000)
        try staged.accept(failed, mode: .fixture)
        try disk.save([staged])
        let offline = Curator(readConnection: { connection }) { _, _, command in
            XCTAssertNil(command)
            XCTAssertEqual(try disk.load().first?.audioChange, false)
            throw Failure.disconnected
        }
        offline.path = [failed.id]
        offline.act(Action(action: "audio", enabled: false))
        XCTAssertEqual(try disk.load().first?.audioChange, false)
        await offline.task?.value
        XCTAssertEqual(offline.notice, Failure.disconnected.localizedDescription)
        XCTAssertEqual(offline.selected?.approvedAudio, false)

        var latest = failed
        var sent = [Action]()
        let reopened = Curator(readConnection: { connection }) { _, _, command in
            if let command { sent.append(command) }
            return latest
        }
        reopened.open(failed.id)
        await reopened.task?.value
        let retry = Action(action: "retry", revision: failed.revision)
        reopened.act(retry)
        await reopened.task?.value
        XCTAssertTrue(sent.isEmpty)
        XCTAssertEqual(reopened.selected?.audioChange, false)
        XCTAssertEqual(reopened.selected?.job?.audioBytes, 32_000)
        // The server did process the withdrawal, but the phone missed its response.
        latest = snapshot(failed, .failed, retry: true)
        reopened.refresh()
        await reopened.task?.value
        XCTAssertNil(try disk.load().first?.audioChange)
        XCTAssertEqual(reopened.selected?.approvedAudio, false)
        XCTAssertTrue(sent.isEmpty)
        reopened.act(retry)
        await reopened.task?.value
        XCTAssertTrue(sent.isEmpty, "No retry on a stale approval")
        let fresh = Action(action: "retry", revision: latest.revision)
        reopened.act(fresh)
        await reopened.task?.value
        XCTAssertEqual(sent, [fresh])
    }

    @MainActor func testLateRetryResponseCannotUndoWithdrawal() async throws {
        let connection = phone
        let disk = try LibraryStore(scope: connection.scope)
        defer { try? disk.clear() }
        let failed = snapshot(try sample(), .failed, retry: true, audio: true)
        let confirmed = snapshot(failed, .failed, retry: true)
        try disk.save([saved(failed)])
        let posted = expectation(description: "Retry was posted before withdrawal")
        var delayed: CheckedContinuation<Job, Never>?
        let app = Curator(readConnection: { connection }) { _, _, command in
            guard let command else { return failed }
            if command.action == "retry" {
                return await withCheckedContinuation { delayed = $0; posted.fulfill() }
            }
            XCTAssertEqual(command, Action(action: "audio", enabled: false))
            return confirmed
        }
        app.path = [failed.id]
        app.act(Action(action: "retry", revision: failed.revision))
        let prior = app.task
        await fulfillment(of: [posted], timeout: 3)
        app.act(Action(action: "audio", enabled: false))
        await app.task?.value
        delayed?.resume(returning: snapshot(failed, .failed, retry: true, audio: true))
        await prior?.value
        XCTAssertEqual(try disk.load().first?.job?.audio, false)
        XCTAssertEqual(app.selected?.approvedAudio, false)
        XCTAssertNil(app.notice)
    }

    func testPendingWithdrawalStopsResumeAndNewWorkButNotCancellation() throws {
        let base = try sample()
        var review = try saved(snapshot(base, .cancelled, resume: true, audio: true))
        XCTAssertTrue(review.canResume)
        review.audioChange = false
        XCTAssertFalse(review.permits(Action(action: "resume")))
        XCTAssertFalse(review.permits(Action(action: "audio", enabled: true)))
        review = try saved(snapshot(base, .waiting, audio: true))
        review.audioChange = false
        XCTAssertFalse(review.canContinue)
        XCTAssertTrue(review.permits(Action(action: "cancel")))
        let available = Action(action: "available", asset: "a002")
        review = try saved(snapshot(base, .partial, newWork: true, audio: true, missing: true))
        XCTAssertTrue(review.permits(available))
        XCTAssertTrue(review.canReassess)
        review.audioChange = false
        XCTAssertFalse(review.permits(available))
        XCTAssertFalse(review.canReassess)
        review = try saved(snapshot(base, .partial, missing: true))
        XCTAssertFalse(review.permits(available))
        XCTAssertFalse(review.canReassess)
        XCTAssertTrue(review.canCorrect)
    }

    @MainActor func testActionsRecheckServerPermissionsAndKeepExhaustedChoicesEditable() async throws {
        let connection = phone
        let disk = try LibraryStore(scope: connection.scope)
        defer { try? disk.clear() }
        let base = try sample()
        let cancelled = snapshot(base, .cancelled, resume: true)
        let interrupted = snapshot(base, .cancelled, retry: true)
        let partial = snapshot(base, .partial, newWork: true)
        let exhausted = snapshot(partial, .partial)
        let resume = Action(action: "resume")
        let retry = Action(action: "retry", revision: cancelled.revision)
        let lock = Action(action: "lock", asset: "a001")
        let reassess = Action(action: "reassess", instruction: "More motion")
        let cases: [(Job, Job, Action, Bool)] = [
            (cancelled, cancelled, resume, true), (cancelled, cancelled, retry, false),
            (cancelled, interrupted, resume, false), (interrupted, interrupted, retry, true),
            (interrupted, snapshot(base, .cancelled), retry, false),
            (interrupted, interrupted, lock, false), (base, base, lock, false),
            (partial, partial, reassess, true), (partial, exhausted, reassess, false),
            (exhausted, exhausted, lock, true)
        ]
        for (initial, latest, action, permitted) in cases {
            try disk.save([saved(initial)])
            var sent = [Action]()
            let app = Curator(readConnection: { connection }) { _, _, command in
                if let command {
                    sent.append(command)
                    throw Failure.disconnected
                }
                return latest
            }
            app.path = [initial.id]
            app.act(action)
            await app.task?.value
            XCTAssertEqual(sent, permitted ? [action] : [], "\(initial.status) to \(latest.status)")
        }
    }

    func testNoExportWithoutVerifiedRequestMap() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "v1", withExtension: "json"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let data = try JSONSerialization.data(withJSONObject: XCTUnwrap(object["job"]))
        let job = try Wire.decode(Job.self, data)
        let review = Review(catalog: Catalog(items: [], title: "Empty"), audio: false, id: job.id)
        XCTAssertThrowsError(try review.report(data, mode: .fixture))
    }
}
