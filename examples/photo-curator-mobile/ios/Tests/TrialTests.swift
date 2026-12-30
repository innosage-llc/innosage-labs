import XCTest
import SwiftUI
import UIKit
import Photos
import AVFoundation
@testable import Weekend

final class TrialTests: XCTestCase {
    func testReadingAndDestructiveActionContrastOnEveryReviewSurface() {
        func luminance(_ color: UIColor, _ traits: UITraitCollection) -> CGFloat {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            let resolved = color.resolvedColor(with: traits)
            XCTAssertTrue(resolved.getRed(&r, green: &g, blue: &b, alpha: &a))
            XCTAssertEqual(a, 1, accuracy: 0.001)
            func linear(_ c: CGFloat) -> CGFloat {
                c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
        }
        for style in [UIUserInterfaceStyle.light, .dark] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            for surface in [UIColor.systemBackground, .secondarySystemGroupedBackground, UIColor(Color.deskBackground)] {
                for textColor in [Color.curatorSupportingText, .curatorDestructiveText] {
                    let text = luminance(UIColor(textColor), traits)
                    let bg = luminance(surface, traits)
                    XCTAssertGreaterThanOrEqual((max(text, bg) + 0.05) / (min(text, bg) + 0.05), 4.5,
                                                "Body text must remain readable on review and permission surfaces.")
                }
            }
        }
    }

    func testOnlyShortLivedLocalCodes() throws {
        let now = Int(Date().timeIntervalSince1970)
        func code(_ host: String, ttl: Int = 250) -> Scan {
            Scan(v: 1, origin: "https://\(host):8743", pin: String(repeating: "a", count: 64),
                 challenge: String(repeating: "b", count: 43), expires: now + ttl,
                 mode: .live, provider: "OpenAI")
        }
        for host in ["10.0.0.1", "172.16.0.1", "192.168.1.2"] {
            try code(host).check(now: now)
        }
        for host in ["8.8.8.8", "review.local", "172.32.0.1", "192.168.01.3", "10.2", "[::1]"] {
            XCTAssertThrowsError(try code(host).check(now: now))
        }
        for offset in [-90, -60, -1, 0, 1, 60, 90] {
            let code = code("10.0.0.1", ttl: 300)
            XCTAssertNoThrow(try code.check(now: now + offset))
            XCTAssertNoThrow(try code.check(now: now + 299 + offset))
        }
        for ttl in [-90, -86400, 391, 86400] {
            XCTAssertThrowsError(try code("10.0.0.1", ttl: ttl).check(now: now)) { error in
                XCTAssertEqual(error.localizedDescription, (ttl < 0 ? Failure.expired : Failure.clock).localizedDescription)
            }
        }
    }

    @MainActor func testColdLaunchDiscardUnconfirmedHostAndReturnOffline() throws {
        let app = Curator(readConnection: { nil })
        XCTAssertTrue(app.loaded)
        XCTAssertNil(app.connection)
        let scan = Scan(v: 1, origin: "https://10.0.0.1:8743", pin: String(repeating: "a", count: 64),
                        challenge: String(repeating: "b", count: 43),
                        expires: Int(Date().timeIntervalSince1970) + 120, mode: .live, provider: "OpenAI")
        app.scanCode(try JSONEncoder().encode(scan))
        XCTAssertEqual(app.sheet, .pairing)
        app.sheet = nil
        app.pair()
        XCTAssertNil(app.scan)
        XCTAssertNil(app.task)
        app.background()
        XCTAssertNil(app.offer)
        let phone = Connection(endpoint: scan.endpoint, token: "synthetic", scope: UUID())
        let returning = Curator(readConnection: { phone })
        XCTAssertEqual(returning.connection?.scope, phone.scope)
        XCTAssertNil(returning.task)
    }

    @MainActor func testDeclineCannotStartAndUnavailableItemsStayLocal() async throws {
        let endpoint = Endpoint(origin: "https://10.0.0.1:8743", pin: String(repeating: "a", count: 64), mode: .live)
        let phone = Connection(endpoint: endpoint, token: "synthetic", scope: UUID(),
                               budget: Budget(jobCents: 100, totalCents: 500, remainingCents: 123, holdCents: 54))
        let app = Curator(readConnection: { phone }, requestService: { _ in nil }, requestBudget: { _ in try XCTUnwrap(phone.budget) })
        app.refreshService()
        await app.task?.value
        let item = LocalItem(asset: Asset(id: "a001", kind: .photo, durationMs: 0, day: 0,
                                          minute: 80, available: true))
        let selection = Catalog(items: [item], title: "Weekend")
        try app.present(selection)
        app.sheet = nil
        app.start(audio: true, allowAI: true)
        XCTAssertNil(app.task)
        XCTAssertTrue(app.reviews.isEmpty)
        try app.present(selection)
        app.start(audio: false, allowAI: false)
        XCTAssertNil(app.task)
        app.background()
        XCTAssertNil(app.offer)
        app.foreground()
        await app.task?.value
        app.start(audio: true, allowAI: true)
        XCTAssertNil(app.task)
        XCTAssertThrowsError(try app.present(Catalog(items: [], title: "None")))
        var missing = item
        missing.asset.available = false
        XCTAssertThrowsError(try app.present(Catalog(items: [missing], title: "Cloud only")))
        XCTAssertNil(app.task)
        XCTAssertTrue(app.reviews.isEmpty)
    }

    @MainActor func testNoNewReviewBelowTheHold() async throws {
        let endpoint = Endpoint(origin: "https://127.0.0.1:8743", pin: String(repeating: "a", count: 64), mode: .live)
        let phone = Connection(endpoint: endpoint, token: "synthetic", scope: UUID(),
                               budget: Budget(jobCents: 100, totalCents: 500, remainingCents: 53, holdCents: 54))
        let app = Curator(readConnection: { phone }, requestService: { _ in nil }, requestBudget: { _ in try XCTUnwrap(phone.budget) })
        app.refreshService()
        await app.task?.value
        let item = LocalItem(asset: Asset(id: "a001", kind: .photo, durationMs: 0, day: 0,
                                          minute: 80, available: true))
        try app.present(Catalog(items: [item], title: "Weekend"))
        app.start(audio: false, allowAI: true)
        XCTAssertNil(app.task)
        app.pause()
        XCTAssertEqual(app.sheet, .approve)
        XCTAssertEqual(app.offer?.items.count, 1)
        XCTAssertTrue(app.reviews.isEmpty && app.path.isEmpty)
    }

    func testPermissionRecoveryGuidance() {
        XCTAssertEqual(Access.camera(.denied), .blocked)
        XCTAssertEqual(Access.camera(.restricted), .blocked)
        XCTAssertEqual(Access.photos(.limited), .limited)
        XCTAssertEqual(Access.photos(.denied), .blocked)
        XCTAssertTrue(Failure.disconnected.localizedDescription.contains("Local Network"))
        XCTAssertTrue(Failure.unavailable.localizedDescription.contains("Photos"))
        XCTAssertTrue(Failure.empty.localizedDescription.contains("dates"))
        XCTAssertTrue(Failure.http(401).localizedDescription.contains("Pair"))
        XCTAssertTrue(Failure.http(429).localizedDescription.contains("refresh"))
    }
}

#if targetEnvironment(simulator)
final class InterruptedPairingTests: XCTestCase {
    func testSeedInterruptedSelection() async throws {
        guard Fixture.isProvisioned, try Keychain.read() == nil else { throw Failure.unsafe }
        let file = Fixture.root.appending(path: "interrupted.json")
        let scan = try Wire.decode(Scan.self, Data(contentsOf: file))
        try FileManager.default.removeItem(at: file)
        guard scan.mode == .live, try scan.endpoint.checkedURL().host == "127.0.0.1" else {
            throw Failure.unsafe
        }
        let phone = try await Connection.pair(scan)
        let source = try Fixture.load().items[0]
        let saved = Review(catalog: Catalog(items: [source], title: "Sunny Park"), audio: true)
        try LibraryStore(scope: phone.scope).save([saved])
        try Keychain.save(phone)
    }
}

final class ConsentPairingTests: XCTestCase {
    // Pair only to the harness-owned stub. The app's sample scanner must
    // continue to reject every live-mode QR, even in a debug build.
    func testReturnToScriptedConsent() async throws {
        guard Fixture.isProvisioned, try Keychain.read() == nil else { throw Failure.unsafe }
        let file = Fixture.root.appending(path: "consent-control.json")
        let scan = try Wire.decode(Scan.self, Data(contentsOf: file))
        try FileManager.default.removeItem(at: file)
        guard scan.mode == .live, try scan.endpoint.checkedURL().host == "127.0.0.1" else {
            throw Failure.unsafe
        }
        let phone = try await Connection.pair(scan)
        XCTAssertEqual(phone.budget?.local?.holdCents, 54)
        try Keychain.save(phone)
        XCTAssertEqual(try Keychain.read()?.scope, phone.scope)
    }
}
#endif
