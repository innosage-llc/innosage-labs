import XCTest
import Photos
@testable import Weekend

final class ContractTests: XCTestCase {
    func testHostedRedirectCannotForwardSecretOrMedia() throws {
        let origin = try XCTUnwrap(URL(string: Endpoint.reviewedHostedOrigin))
        let other = try XCTUnwrap(URL(string: "https://example.invalid"))
        let delegate = PinnedServer(url: origin, pin: "")
        let session = URLSession(configuration: .ephemeral)
        let task = session.dataTask(with: origin)
        defer { task.cancel(); session.invalidateAndCancel() }
        let response = try XCTUnwrap(HTTPURLResponse(url: origin, statusCode: 307,
                                                      httpVersion: nil, headerFields: ["Location": other.absoluteString]))
        var request = URLRequest(url: other)
        request.httpMethod = "POST"
        request.httpBody = Data("synthetic".utf8)
        request.setValue("Bearer synthetic", forHTTPHeaderField: "Authorization")
        let refused = expectation(description: "redirect denied")
        delegate.urlSession(session, task: task, willPerformHTTPRedirection: response, newRequest: request) {
            XCTAssertNil($0)
            refused.fulfill()
        }
        wait(for: [refused], timeout: 1)
    }

    func testHostedInviteAndServiceContract() throws {
        let code = "sample_invite_code_123456"
        XCTAssertEqual(try Endpoint.inviteCode(code), code)
        XCTAssertEqual(try Endpoint.inviteCode("https://photo-curator-staging.innosage.co/invite?code=" + code), code)
        for invalid in ["short", "https://evil.example/invite?code=" + code,
                        "https://photo-curator-staging.innosage.co/invite?code=" + code + "&code=" + code,
                        "https://photo-curator-staging.innosage.co:443/invite?code=" + code,
                        "https://photo-curator-staging.innosage.co/invite?code=" + code + "#x"] {
            XCTAssertThrowsError(try Endpoint.inviteCode(invalid))
        }
        XCTAssertThrowsError(try Endpoint(origin: "https://evil.example", pin: "", mode: .live).checkedURL())
        XCTAssertThrowsError(try Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .fixture).checkedURL())
        if Endpoint.hostedOrigin == nil {
            XCTAssertThrowsError(try Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live).checkedURL())
        }
        let status = try Wire.decode(ServiceStatus.self, Data(#"{"funding":"trial","ready":true,"supportsBYOK":true,"provider":"OpenAI"}"#.utf8))
        XCTAssertNoThrow(try status.validate(hosted: true))
        XCTAssertThrowsError(try status.validate(hosted: false))
        XCTAssertThrowsError(try Wire.decode(ServiceStatus.self, Data(#"{"funding":"trial","ready":true,"supportsBYOK":true,"provider":"OpenAI","key":"unexpected"}"#.utf8)))
        XCTAssertThrowsError(try ServiceStatus(funding: .disabled, ready: true, supportsBYOK: true, provider: "OpenAI").validate(hosted: true))
    }

    private func sample(_ key: String) throws -> Data {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "v1", withExtension: "json"))
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        return try JSONSerialization.data(withJSONObject: XCTUnwrap(object?[key]))
    }

    func testSharedWireAndScopedReview() throws {
        let create = try Wire.decode(Create.self, sample("create"))
        let job = try Wire.decode(Job.self, sample("job"))
        try job.validate(create, mode: .fixture, revision: 2)
        var observed = try XCTUnwrap(job.requests.first)
        observed.timesMs = [0, 966, 1966]
        let upload = Upload(observed: observed, data: [Data([1]), Data([2]), Data([3])])
        let expected = try JSONSerialization.jsonObject(with: sample("timedUpload")) as? NSDictionary
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(upload)) as? NSDictionary
        XCTAssertEqual(encoded, expected)
        var invalid = try XCTUnwrap(JSONSerialization.jsonObject(with: sample("job")) as? [String: Any])
        invalid["resumeAllowed"] = true
        let changed = try Wire.decode(Job.self, JSONSerialization.data(withJSONObject: invalid))
        XCTAssertThrowsError(try changed.validate(create, mode: .fixture, revision: 2))
        XCTAssertThrowsError(try job.validate(create, mode: .live, revision: 2))
        XCTAssertThrowsError(try job.validate(create, mode: .fixture, revision: 3))
        var mismatched = create
        mismatched.assets.removeLast()
        XCTAssertThrowsError(try job.validate(mismatched, mode: .fixture, revision: 2))
        var forged = job
        forged.status = .complete
        XCTAssertThrowsError(try forged.validate(create, mode: .fixture, revision: 2))
        XCTAssertEqual(try Wire.decode(Paired.self, sample("paired")).mode, .fixture)
        XCTAssertEqual(try Wire.decode(Action.self, sample("action")), Action(action: "lock", asset: "a001"))
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(create)) as? NSDictionary
        XCTAssertEqual(object, try JSONSerialization.jsonObject(with: sample("create")) as? NSDictionary)
    }

    func testRetryOnlyForUserConfirmedRevision() throws {
        let action = Action(action: "retry", revision: 7)
        try action.checkRevision(7)
        try Action(action: "finish", revision: 7).checkRevision(7)
        XCTAssertThrowsError(try Action(action: "finish", revision: 6).checkRevision(7))
        XCTAssertThrowsError(try action.checkRevision(8))
        XCTAssertThrowsError(try Action(action: "retry").checkRevision(7))
        XCTAssertThrowsError(try Action(action: "resume", revision: 7).checkRevision(7))
        let payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(action)) as? NSDictionary
        XCTAssertEqual(payload, ["action": "retry", "revision": 7])
    }

    func testScanIsStrictAndExpires() throws {
        var qr = try Wire.decode(Scan.self, sample("qr"))
        try qr.check(now: qr.expires - 1)
        XCTAssertThrowsError(try qr.check(now: qr.expires + 90))
        for invalid in ["http://localhost:8743", "https://user@localhost:8743", "https://localhost:8743/",
                        "https://localhost:443?x", "https://localhost:443#", "https://evil%2Elocal:443",
                        "https://localhost", "https://localhost:99999"] {
            var bad = qr
            bad.origin = invalid
            XCTAssertThrowsError(try bad.check(now: qr.expires - 1))
        }
        var extra = try XCTUnwrap(JSONSerialization.jsonObject(with: sample("qr")) as? [String: Any])
        extra["unexpected"] = "field"
        XCTAssertThrowsError(try Wire.decode(Scan.self, JSONSerialization.data(withJSONObject: extra)))
        qr.provider = "OpenAI"
        XCTAssertThrowsError(try qr.check(now: qr.expires - 1))
        qr.provider = "Offline replay"
        qr.pin = String(repeating: "G", count: 64)
        XCTAssertThrowsError(try qr.check(now: qr.expires - 1))
    }

    func testMotionRequiresOneSourceWithThreePresentationTimes() {
        var clip = Request(id: "clip", asset: "a006", kind: .clip, timesMs: [300, 500, 680],
                           startMs: 250, endMs: 700)
        XCTAssertTrue(clip.supports(start: 250, end: 700))
        XCTAssertFalse(clip.supports(start: 240, end: 700))
        XCTAssertFalse(clip.supports(start: 250, end: 680))
        clip.timesMs = [300, 300, 680]
        XCTAssertFalse(clip.supports(start: 250, end: 700))
    }

    func testOnlyBoundedRequestedEvidence() throws {
        for kind in [Request.Kind.preview, .frames, .clip] {
            XCTAssertEqual(kind.jpegByteLimit, 192 * 1024)
        }
        XCTAssertEqual(Request.Kind.detail.jpegByteLimit, 512 * 1024)
        XCTAssertEqual(Request.Kind.audio.jpegByteLimit, 0)
        let job = try Wire.decode(Job.self, sample("job"))
        let movie = job.assets[1]
        let photo = job.assets[0]
        var request = job.requests[0]
        try request.check(movie, audio: false)
        XCTAssertThrowsError(try request.check(photo, audio: false))
        for bad in [[0, 1], [0, 1, 1], [2, 0, 1], [-1, 1, 2], [1, 2, 2200], [1, 2, Int.max], Array(0...9)] {
            request.timesMs = bad
            XCTAssertThrowsError(try request.check(movie, audio: true))
        }
        request.kind = .clip
        request.timesMs = [20, 30, 40]
        request.startMs = 20
        request.endMs = 41
        try request.check(movie, audio: false)
        request.endMs = 40
        XCTAssertThrowsError(try request.check(movie, audio: true))
        request.kind = .audio
        request.timesMs = []
        XCTAssertThrowsError(try request.check(movie, audio: false))
        try request.check(movie, audio: true)
        request.endMs = Int.max
        XCTAssertThrowsError(try request.check(movie, audio: true))
        request = Request(id: "r", asset: photo.id, kind: .detail, timesMs: [], startMs: 0, endMs: 0)
        request.crop = [0, 0.1, 0.99, 0.9]
        try request.check(photo, audio: false)
        request.crop = [0.5, 0, 0.9, 0.9]
        XCTAssertThrowsError(try request.check(photo, audio: false))
    }

    func testLocalWeekendBoundariesAndPermissionStates() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        let monday = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 9, hour: 1)))
        let weekend = WeekendRange.last(before: monday, calendar: calendar)
        XCTAssertEqual(calendar.component(.weekday, from: weekend.start), 7)
        XCTAssertEqual(calendar.component(.hour, from: weekend.start), 0)
        XCTAssertEqual(weekend.end.timeIntervalSince(weekend.start), 47 * 3600)
        XCTAssertTrue(weekend.includes(weekend.start))
        XCTAssertFalse(weekend.includes(weekend.end))
        let afterFall = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 11, day: 2)))
        let fall = WeekendRange.last(before: afterFall, calendar: calendar)
        XCTAssertEqual(fall.end.timeIntervalSince(fall.start), 49 * 3600)
        let early = fall.start.addingTimeInterval(25 * 3600 + 59 * 60)
        let late = early.addingTimeInterval(120)
        XCTAssertTrue(fall.includes(early) && fall.includes(late))
        XCTAssertEqual([early, late].map { 60 * calendar.component(.hour, from: $0) +
            calendar.component(.minute, from: $0) }, [119, 61])
        XCTAssertEqual(Access.photos(.authorized), .full)
        XCTAssertEqual(Access.photos(.limited), .limited)
        XCTAssertEqual(Access.photos(.denied), .blocked)
        XCTAssertEqual(Access.camera(.denied), .blocked)
        XCTAssertEqual(Access.camera(.notDetermined), .ask)
    }
}
