import XCTest
@testable import Weekend

final class RecoveryTests: XCTestCase {
    func testInterruptedUploadAndInvalidEvidence() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "v1", withExtension: "json"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let job = try Wire.decode(Job.self, JSONSerialization.data(withJSONObject: XCTUnwrap(object["job"])))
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
