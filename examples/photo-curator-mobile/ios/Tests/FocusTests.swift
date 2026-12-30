import XCTest
@testable import Weekend

#if targetEnvironment(simulator)
@MainActor
final class FocusTests: XCTestCase {
    private func idle(_ app: Curator) async throws -> Job {
        for _ in 0..<600 where app.busy { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertFalse(app.busy)
        XCTAssertNil(app.notice)
        return try XCTUnwrap(app.selected?.job)
    }

    private func interruptedAudioCreation(_ phone: Connection, _ disk: LibraryStore) async throws {
        let selection = try Catalog(items: Array(Fixture.load().items.prefix(2)), title: "Interrupted")
        // An explicit opt-out must also interrupt an outstanding create.
        var waiting: String?
        let paused = Curator(readConnection: { phone }, createJob: { _, request in
            waiting = request.id
            try await Task.sleep(for: .seconds(20))
            throw Failure.disconnected
        })
        paused.refreshService()
        await paused.task?.value
        try paused.present(selection)
        paused.start(audio: true, allowAI: true)
        let running = paused.task
        for _ in 0..<200 where waiting == nil { try await Task.sleep(for: .milliseconds(25)) }
        let id = try XCTUnwrap(waiting)
        paused.withdrawBeforeCreation()
        await running?.value
        XCTAssertEqual(try disk.load().first?.approvedAudio, false)
        XCTAssertNil(paused.selected?.inFlight)
        do {
            _ = try await phone.api.job(id)
            XCTFail("A cancelled create sent a job")
        } catch Failure.http(404) {}
        try disk.clear()

        let interrupted = Curator(readConnection: { phone }, createJob: { _, request in
            XCTAssertTrue(request.audio)
            throw Failure.disconnected
        })
        interrupted.refreshService()
        await interrupted.task?.value
        try interrupted.present(selection)
        interrupted.start(audio: true, allowAI: true)
        await interrupted.task?.value
        let pending = try XCTUnwrap(disk.load().first)
        XCTAssertTrue(pending.approvedAudio)
        XCTAssertNil(pending.job)
        let app = Curator(readConnection: { phone })
        app.path = [pending.id]
        app.refresh(continueWork: true, recreate: true)
        await app.task?.value
        XCTAssertEqual(app.sheet, .approve)
        app.start(audio: false, allowAI: true)
        XCTAssertNil(app.sheet)
        XCTAssertEqual(app.selected?.approvedAudio, false)
        XCTAssertEqual(try disk.load().first?.approvedAudio, false)
        do {
            _ = try await phone.api.job(pending.id)
            XCTFail("Re-consent must not submit or transfer")
        } catch Failure.http(404) {}
        // Relaunch between opt-out and retry. Lose the subsequent creation
        // ACK after the Mac commits. No media may leave until renewed consent.
        var posted = 0
        let retry = Curator(readConnection: { phone }, createJob: { api, body in
            posted += 1
            XCTAssertFalse(body.audio)
            let first = try await api.job(body.id, body: body)
            let replay = try await api.job(body.id, body: body)
            XCTAssertEqual(first.revision, replay.revision)
            XCTAssertEqual(first.requests, replay.requests)
            throw Failure.disconnected
        })
        retry.path = [pending.id]
        retry.refresh(continueWork: true, recreate: true)
        await retry.task?.value
        XCTAssertEqual(retry.sheet, .approve)
        retry.start(audio: true, allowAI: true)
        XCTAssertEqual(retry.sheet, .approve)
        retry.start(audio: false, allowAI: true)
        retry.refresh(continueWork: true, recreate: true)
        await retry.task?.value
        XCTAssertEqual(posted, 1)
        let initial = try await phone.api.job(pending.id)
        XCTAssertFalse(initial.audio)
        XCTAssertEqual(initial.bytes, 0)
        let saved = Curator(readConnection: { phone })
        saved.path = [pending.id]
        saved.refresh(continueWork: true, recreate: true)
        await saved.task?.value
        XCTAssertEqual(saved.sheet, .approve)
        XCTAssertEqual(saved.selected?.job?.bytes, 0)
        saved.start(audio: false, allowAI: true)
        saved.refresh(continueWork: true)
        let result = try await idle(saved)
        XCTAssertEqual(result.status, .complete)
        XCTAssertEqual(result.audioBytes, 0)
        XCTAssertFalse(result.audio)
        XCTAssertGreaterThan(result.bytes, 0)
        try await phone.api.remove(pending.id)
        try disk.clear()

        // A late original create can still report audio enabled. Quarantine
        // that response until a separate, idempotent opt-out is confirmed.
        try disk.save([pending])
        let late = Curator(readConnection: { phone }) { api, id, action in
            guard let action else { return try await api.job(id) }
            _ = try await api.job(id, route: "/action", body: action)
            throw Failure.disconnected
        }
        late.path = [pending.id]
        late.refresh(continueWork: true, recreate: true)
        await late.task?.value
        late.start(audio: false, allowAI: true)
        _ = try await phone.api.allowing(phone.budget).job(pending.id, body: pending.create)
        late.refresh(continueWork: true, recreate: true)
        await late.task?.value
        XCTAssertEqual(late.selected?.withdrawalPending, true)
        XCTAssertEqual(late.selected?.job?.bytes, 0)
        late.act(Action(action: "audio", enabled: false))
        await late.task?.value
        let reconciled = Curator(readConnection: { phone })
        reconciled.path = [pending.id]
        reconciled.act(Action(action: "audio", enabled: false))
        await reconciled.task?.value
        XCTAssertNil(reconciled.notice)
        XCTAssertEqual(reconciled.selected?.withdrawalPending, false)
        XCTAssertEqual(reconciled.selected?.job?.audio, false)
        XCTAssertEqual(reconciled.selected?.job?.bytes, 0)
        try await phone.api.remove(pending.id)
        try disk.clear()
    }

    func testApprovalDeclineRestartAndReversedComparison() async throws {
        let file = Fixture.root.appending(path: "focus-pair.json")
        guard Fixture.isProvisioned else { throw Failure.unsafe }
        let scan = try Wire.decode(Scan.self, Data(contentsOf: file))
        try FileManager.default.removeItem(at: file)
        guard scan.mode == .live, try scan.endpoint.checkedURL().host == "127.0.0.1" else {
            throw Failure.unsafe
        }
        let phone = try await Connection.pair(scan)
        let disk = try LibraryStore(scope: phone.scope)
        let names = ["a001", "a002"]
        try await interruptedAudioCreation(phone, disk)
        // The cached limit changed while the permission sheet was open.
        var old = phone
        old.budget = Budget(jobCents: 60, totalCents: 80, remainingCents: 75, holdCents: 54)
        var first = true
        let stale = Curator(readConnection: { old }, requestBudget: { api in
            if first { first = false; return try XCTUnwrap(old.budget) }
            return try await api.budget()
        })
        stale.refreshService()
        await stale.task?.value
        try stale.present(Catalog(items: [try Fixture.load().items[0]], title: "Changed limits"))
        stale.start(audio: false, allowAI: true)
        await stale.task?.value
        XCTAssertEqual(stale.sheet, .approve)
        XCTAssertEqual(stale.connection?.budget?.local?.jobCents, 100)
        XCTAssertNil(stale.selected)
        XCTAssertTrue(try disk.load().isEmpty)
        let uncreated = try Review(catalog: XCTUnwrap(stale.offer), audio: false)
        try disk.save([uncreated])
        let relaunched = Curator(readConnection: { phone })
        relaunched.path = [uncreated.id]
        relaunched.refresh(continueWork: true, recreate: true)
        await relaunched.task?.value
        XCTAssertEqual(relaunched.sheet, .approve)
        do {
            _ = try await phone.api.job(uncreated.id)
            XCTFail("A restored job was created without permission")
        } catch Failure.http(404) {}
        try disk.clear()
        let preference = "Choose one photo of this print for a large catalogue reproduction. " +
            "Prioritize how clearly the individual engraved lines inside the silver moon are resolved " +
            "over small differences in framing."
        for index in 0...1 {
            let items = names.map { name in
                LocalItem(asset: Asset(id: name, kind: .photo, durationMs: 0, day: 0,
                                       minute: 882, available: true), file: "moon-\(index)-\(name).jpg")
            }
            var review = Review(catalog: Catalog(items: items, title: "Moonrise"), audio: false)
            let start = try await phone.api.allowing(phone.budget).job(review.id, body: review.create)
            try review.accept(start, mode: .live)
            try disk.save([review])
            var previous = phone
            if index == 0 { previous.budget = nil }
            let app = Curator(readConnection: { previous })
            app.path = [review.id]
            app.refresh(continueWork: true)
            await app.task?.value
            let before = try await phone.api.job(review.id)
            XCTAssertEqual(before.bytes, 0, "A restored review must not upload before consent")
            XCTAssertEqual(before.revision, start.revision)
            XCTAssertEqual(app.sheet, .approve)
            guard app.sheet == .approve else { return }
            app.sheet = nil
            app.refresh(continueWork: true)
            await app.task?.value
            XCTAssertEqual(app.sheet, .approve)
            app.start(audio: false, allowAI: false)
            XCTAssertNil(app.task)
            app.start(audio: false, allowAI: true)
            app.refresh(continueWork: true)
            let initial = try await idle(app)
            XCTAssertEqual(initial.status, .complete)
            XCTAssertTrue(initial.auditProvider.contains("gpt-6-luna"))
            XCTAssertTrue(initial.auditProvider.contains("medium"))
            XCTAssertEqual(initial.reviewed, 2)
            let saved = Curator(readConnection: { phone })
            saved.path = [review.id]
            for action in [Action(action: "reassess", instruction: preference),
                           Action(action: "compare", instruction: preference, revision: initial.revision, assets: names)] {
                saved.act(action)
                await saved.task?.value
                XCTAssertEqual(saved.sheet, .approve)
                saved.sheet = nil
                let same = try await phone.api.job(review.id)
                XCTAssertEqual(same.revision, initial.revision)
                XCTAssertEqual(same.decisions, initial.decisions)
                XCTAssertEqual(saved.exportPicks, initial.picks)
            }
            func compare(_ job: Job) {
                app.act(Action(action: "compare", instruction: preference,
                               revision: job.revision, assets: names))
            }
            compare(initial)
            let pending = try await idle(app)
            XCTAssertEqual(pending.requests.map(\.kind), [.detail, .detail])
            XCTAssertEqual(pending.requests.map(\.asset), names)
            XCTAssertEqual(app.selected?.pendingDetails.count, 2)
            app.refresh(continueWork: true)
            let paused = try await idle(app)
            XCTAssertEqual(paused.bytes, pending.bytes)
            if index == 0 {
                // A fresh turn cannot inherit approval granted to stale requests.
                let changed = try await phone.api.job(review.id, route: "/action",
                                                      body: Action(action: "cancel"))
                XCTAssertEqual(changed.status, .partial)
                app.sendDetails()
                for _ in 0..<100 where app.busy { try await Task.sleep(for: .milliseconds(50)) }
                XCTAssertNotNil(app.notice)
                app.refresh()
            } else {
                app.act(Action(action: "cancel"))
            }
            let declined = try await idle(app)
            XCTAssertEqual(declined.status, .partial)
            XCTAssertEqual(declined.bytes, pending.bytes)
            XCTAssertEqual(declined.decisions, initial.decisions)
            compare(declined)
            let again = try await idle(app)
            XCTAssertNotEqual(again.requests, pending.requests)
            let restored = Curator(readConnection: { phone })
            restored.open(review.id)
            let frozen = try await idle(restored)
            XCTAssertEqual(frozen.requests, again.requests)
            XCTAssertEqual(frozen.bytes, again.bytes)
            restored.sendDetails()
            await restored.task?.value
            XCTAssertEqual(restored.sheet, .approve)
            let unchanged = try await phone.api.job(review.id)
            XCTAssertEqual(unchanged.bytes, frozen.bytes)
            restored.start(audio: false, allowAI: true)
            XCTAssertNil(restored.task)
            if index == 1 {
                let asset = try XCTUnwrap(items.first?.fileURL)
                let data = try Data(contentsOf: asset)
                try FileManager.default.removeItem(at: asset)
                restored.sendDetails()
                for _ in 0..<100 where restored.busy { try await Task.sleep(for: .milliseconds(50)) }
                XCTAssertNotNil(restored.notice)
                let missing = try await phone.api.job(review.id)
                XCTAssertEqual(missing.bytes, frozen.bytes)
                XCTAssertEqual(missing.decisions, initial.decisions)
                try data.write(to: asset)
            }
            restored.sendDetails()
            let done = try await idle(restored)
            XCTAssertEqual(done.status, .complete)
            XCTAssertEqual(done.picks.map(\.id), [names[1-index]])
            XCTAssertEqual(done.usage.input, 400)
            XCTAssertEqual(done.originals + done.audioBytes, 0)
            XCTAssertGreaterThan(done.bytes, frozen.bytes)
            XCTAssertTrue(done.decisions.allSatisfy { $0.evidence.count == 2 })
            let data = try await phone.api.send("/v1/jobs/" + review.id + "/export")
            _ = try XCTUnwrap(restored.selected).report(data, mode: .live)
            try await phone.api.remove(review.id)
        }
        try await phone.api.remove()
    }
}
#endif
