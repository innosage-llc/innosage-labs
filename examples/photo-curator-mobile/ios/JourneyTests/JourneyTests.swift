import XCTest

@MainActor
final class JourneyTests: XCTestCase {
    private let app = XCUIApplication()

    private func tap(_ key: String, timeout: TimeInterval = 15) {
        let element = app.buttons[key].firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: timeout), key)
        for _ in 0..<5 where !element.isHittable { app.swipeUp() }
        element.tap()
    }

    private func capture(_ name: String) {
        let photo = XCTAttachment(screenshot: app.screenshot())
        photo.name = "Weekend-\(name)"
        photo.lifetime = .keepAlways
        add(photo)
    }

    func testWeekend() throws {
        continueAfterFailure = false
        app.launchArguments = ["-weekend-fixture", "-interrupt-window", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        tap("scanFixture")
        tap("approveHost")
        tap("lastWeekend")
        tap("startReview")
        tap("pauseReview")
        app.terminate()
        app.launch()
        tap("openLatest")
        tap("resumeReview")
        XCTAssertTrue(app.staticTexts["complete"].waitForExistence(timeout: 120))
        capture("01-review")
        tap("compareFirst")
        capture("02-compare")
        tap("replaceFirst")
        tap("confirmReplacement")
        let marker = app.descendants(matching: .any)["manualPick"]
        XCTAssertTrue(marker.waitForExistence(timeout: 20))
        let correction = marker.label
        XCTAssertTrue(correction.contains("a002"))
        app.terminate()
        app.launch()
        tap("openLatest")
        XCTAssertTrue(marker.waitForExistence(timeout: 20))
        XCTAssertEqual(marker.label, correction)
        capture("03-restored")
        tap("playFirst")
        XCTAssertTrue(app.descendants(matching: .any)["player"].waitForExistence(timeout: 15))
        tap("closePlayer")
        tap("output")
        capture("04-export")
        tap("sharePicks")
        tap("confirmShare")
        XCTAssertTrue(app.descendants(matching: .any)["nativeShare"].waitForExistence(timeout: 30))
    }
}
