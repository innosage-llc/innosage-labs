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

    private func upload(_ request: Request, review: inout Review, media: Media, api: API) async throws -> Job {
        let item = try XCTUnwrap(review.catalog[request.asset])
        let data = try await media.evidence(request, from: item, audio: review.approvedAudio)
        review.inFlight = Receipt(request: request, bytes: data.reduce(0) { $0 + $1.count })
        let next = try await api.job(review.id, route: "/evidence", body: Upload(request: request.id, data: data))
        try review.accept(next, mode: .fixture)
        return next
    }
}
#endif
