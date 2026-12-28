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
        // The cached limit changed while the permission sheet was open.
        var old = phone
        old.budget = Budget(jobCents: 60, totalCents: 80, remainingCents: 75, holdCents: 54)
        let stale = Curator(readConnection: { old })
        try stale.present(Catalog(items: [try Fixture.load().items[0]], title: "Changed limits"))
        stale.start(audio: false, allowAI: true)
        await stale.task?.value
        XCTAssertEqual(stale.sheet, .approve)
        XCTAssertEqual(stale.connection?.budget?.jobCents, 100)
        let uncreated = try XCTUnwrap(stale.selected)
        XCTAssertNil(uncreated.job)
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
            let start = try await phone.api.job(review.id, body: review.create)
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
