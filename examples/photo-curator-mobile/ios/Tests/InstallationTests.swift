import DeviceCheck
import XCTest
@testable import Weekend

/// Each attempt reconstructs the enrollment object from serialized storage.
/// No DeviceCheck service, network, paid action or real identity is used.
final class InstallationTests: XCTestCase {
    @MainActor private final class Phone {
        var storage = Data()
        var generated = 0
        var challenges = 0
        var attempts = [(String, Data)]()
        var submissions = [DeviceAccess.Registration]()
        var lookups = 0
        var now = Date(timeIntervalSince1970: 10_000)
        var failure: DCError.Code?
        var loseReply = false
        var committed: Bool?

        var stored: DeviceAccess.State {
            get throws {
                if storage.isEmpty { return .empty }
                return try JSONDecoder().decode(DeviceAccess.State.self, from: storage)
            }
        }

        func launch() async throws -> Connection {
            let enrollment = DeviceAccess.Enrollment(
                endpoint: Endpoint(origin: Endpoint.reviewedHostedOrigin, pin: "", mode: .live),
                save: { self.storage = try JSONEncoder().encode($0) },
                generate: {
                    self.generated += 1
                    return String(repeating: self.generated == 1 ? "a" : "b", count: 43)
                }, challenge: { _ in
                    self.challenges += 1
                    return .init(challenge: String(repeating: self.challenges == 1 ? "n" : "s", count: 43),
                                 registered: false)
                }, attest: { key, hash in
                    self.attempts.append((key, hash))
                    if let failure = self.failure { throw DCError(failure) }
                    return Data([1, 2, 3])
                }, register: { submission in
                    self.submissions.append(submission)
                    guard case .registering(let saved, let nonce) = try self.stored else {
                        XCTFail("Missing durable registration intent")
                        throw Failure.storage
                    }
                    XCTAssertEqual(saved.token, submission.key)
                    XCTAssertEqual(nonce, submission.challenge)
                    if self.loseReply { throw Failure.disconnected }
                }, reconcile: { key, nonce in
                    self.lookups += 1
                    XCTAssertEqual(key, self.submissions.last?.key)
                    XCTAssertEqual(nonce, self.submissions.last?.challenge)
                    guard let result = self.committed else { throw Failure.disconnected }
                    return result
                }, now: { self.now })
            return try await enrollment.run(stored)
        }

        func expectHold() async {
            do { _ = try await launch(); XCTFail("Expected enrollment to stay closed") }
            catch {}
        }
    }

    @MainActor func testDiscardOnlyDefinitiveUnregisteredFailure() async throws {
        let phone = Phone()
        phone.failure = .invalidKey
        await phone.expectHold()
        guard case .empty = try phone.stored else { return XCTFail("Failed key retained") }
        XCTAssertTrue(phone.submissions.isEmpty)
        phone.failure = nil
        let accepted = try await phone.launch()
        XCTAssertEqual(phone.generated, 2)
        XCTAssertNotEqual(accepted.token, phone.attempts.first?.0)
        XCTAssertEqual(phone.submissions.count, 1)
    }

    @MainActor func testTransientAppleRetryUsesIdenticalKeyAndClientDataHash() async throws {
        let phone = Phone()
        phone.failure = .serverUnavailable
        await phone.expectHold()
        guard case .pending(let pending, let nonce, _) = try phone.stored else { return XCTFail("Missing pending key") }
        XCTAssertEqual(phone.attempts.first?.1, DeviceAccess.hash(["register", pending.token, nonce]))
        phone.now.addTimeInterval(30)
        phone.failure = nil
        let accepted = try await phone.launch()
        XCTAssertEqual(accepted.scope, pending.scope)
        XCTAssertEqual(phone.challenges, 1)
        XCTAssertEqual(phone.generated, 1)
        XCTAssertEqual(phone.attempts.count, 2)
        XCTAssertEqual(phone.attempts.first?.0, phone.attempts.last?.0)
        XCTAssertEqual(phone.attempts.first?.1, phone.attempts.last?.1)
    }

    @MainActor func testExpiredPendingChallengeNeverSubmitted() async throws {
        let phone = Phone()
        phone.failure = .serverUnavailable
        await phone.expectHold()
        phone.now.addTimeInterval(90)
        phone.failure = nil
        let accepted = try await phone.launch()
        XCTAssertEqual(phone.generated, 2)
        XCTAssertEqual(phone.challenges, 2)
        XCTAssertNotEqual(accepted.token, phone.attempts.first?.0)
        XCTAssertEqual(phone.submissions.map(\.key), [accepted.token])
        XCTAssertEqual(phone.submissions.first?.challenge, String(repeating: "s", count: 43))
    }

    @MainActor func testInterruptedRegistrationReconcilesOnceAndRevocationPersists() async throws {
        let phone = Phone()
        phone.loseReply = true
        await phone.expectHold()
        guard case .registering(let pending, _) = try phone.stored else { return XCTFail("Lost registration") }
        phone.now.addTimeInterval(600)
        await phone.expectHold()
        XCTAssertEqual(phone.generated, 1)
        XCTAssertNil(try phone.stored.connection)
        phone.committed = true
        let recovered = try await phone.launch()
        let reopened = try await phone.launch()
        XCTAssertEqual(recovered.scope, pending.scope)
        XCTAssertEqual(reopened.scope, recovered.scope)
        XCTAssertEqual(phone.lookups, 2)
        XCTAssertEqual(phone.generated, 1)
        XCTAssertEqual(phone.submissions.count, 1)
        phone.storage = try JSONEncoder().encode(DeviceAccess.State.revoked)
        await phone.expectHold()
        await phone.expectHold()
        XCTAssertNil(try phone.stored.connection)
        XCTAssertEqual(phone.generated, 1)
        XCTAssertEqual(phone.submissions.count, 1)
    }

    @MainActor func testAuthoritativeNegativePermitsNewEnrollment() async throws {
        let phone = Phone()
        phone.loseReply = true
        await phone.expectHold()
        phone.committed = false
        phone.loseReply = false
        let accepted = try await phone.launch()
        XCTAssertEqual(phone.lookups, 1)
        XCTAssertEqual(phone.generated, 2)
        XCTAssertNotEqual(accepted.token, phone.submissions.first?.key)
        XCTAssertEqual(accepted.token, phone.submissions.last?.key)
    }
}
