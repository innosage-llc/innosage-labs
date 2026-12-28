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
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        let photo = XCTAttachment(screenshot: app.screenshot())
        photo.name = "Weekend-\(name)"
        photo.lifetime = .keepAlways
        add(photo)
    }

    private func segment(_ key: String) {
        let button = app.segmentedControls.buttons
            .matching(NSPredicate(format: "label BEGINSWITH %@", key)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5), key)
        button.tap()
    }

    func testDeclineScriptedAI() throws {
        continueAfterFailure = false
        app.launchArguments = ["-weekend-fixture", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        tap("lastWeekend")
        let start = app.buttons["startReview"]
        XCTAssertTrue(start.waitForExistence(timeout: 8))
        XCTAssertFalse(start.isEnabled)
        let consent = app.switches["allowAI"].firstMatch
        XCTAssertEqual(consent.value as? String, "0")
        XCTAssertEqual(app.switches["audioOptIn"].firstMatch.value as? String, "0")
        capture("17-recipient")
        app.swipeUp()
        capture("18-limit")
        consent.tap()
        XCTAssertTrue(start.isEnabled)
        tap("declineReview")
        XCTAssertFalse(app.buttons["openLatest"].exists)
        tap("lastWeekend")
        XCTAssertTrue(start.waitForExistence(timeout: 8))
        XCTAssertFalse(start.isEnabled)
        XCTAssertEqual(consent.value as? String, "0")
        tap("declineReview")
        tap("connection")
        tap("revoke")
        tap("confirmRevoke")
        XCTAssertTrue(app.buttons["scanFixture"].waitForExistence(timeout: 10))
        app.terminate()
    }

    func testWeekend() throws {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.buttons["scan"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["pastePairing"].exists)
        XCTAssertFalse(app.buttons["scanFixture"].exists)
        capture("13-setup")
        app.terminate()
        app.launchArguments = ["-weekend-fixture", "-interrupt-window", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        tap("scanFixture")
        capture("14-host")
        tap("approveHost")
        tap("lastWeekend")
        XCTAssertTrue(app.buttons["startReview"].waitForExistence(timeout: 8))
        XCTAssertEqual(app.switches["audioOptIn"].firstMatch.value as? String, "0")
        capture("15-consent")
        tap("declineReview")
        XCTAssertFalse(app.buttons["openLatest"].exists)
        tap("lastWeekend")
        tap("startReview")
        XCTAssertTrue(app.staticTexts["waiting"].waitForExistence(timeout: 10))
        capture("05-analysis")
        tap("pauseReview")
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["openLatest"].waitForExistence(timeout: 8))
        capture("16-return")
        tap("openLatest")
        tap("resumeReview")
        XCTAssertTrue(app.staticTexts["complete"].waitForExistence(timeout: 120))
        capture("01-review")
        tap("event-a001")
        XCTAssertTrue(app.buttons["detail-a001"].waitForExistence(timeout: 8))
        capture("06-event")
        tap("allEvents")
        segment("Similar")
        capture("07-similar")
        tap("detail-a001")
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
        segment("Time")
        segment("Videos")
        XCTAssertTrue(app.staticTexts["decision-a010"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["decision-a010"].label.contains("Keep"))
        capture("08-videos")
        tap("play-a010")
        XCTAssertTrue(app.descendants(matching: .any)["player"].waitForExistence(timeout: 15))
        RunLoop.current.run(until: Date().addingTimeInterval(1.1))
        capture("09-player")
        tap("closePlayer")
        tap("sound")
        let audio = app.switches["audioConsent"].firstMatch
        XCTAssertTrue(audio.waitForExistence(timeout: 5))
        XCTAssertEqual(audio.value as? String, "0")
        capture("10-sound")
        audio.tap()
        tap("allowAudio")
        wait(for: [expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: audio)], timeout: 8)
        audio.tap()
        wait(for: [expectation(for: NSPredicate(format: "value == '0'"), evaluatedWith: audio)], timeout: 8)
        tap("closeSound")
        tap("reassess")
        let instructions = app.descendants(matching: .any)["instructions"].firstMatch
        XCTAssertTrue(instructions.waitForExistence(timeout: 8))
        instructions.tap()
        instructions.typeText("Favor quiet moments")
        capture("11-feedback")
        tap("submitInstructions")
        XCTAssertTrue(app.staticTexts["complete"].waitForExistence(timeout: 120))
        XCTAssertEqual(marker.label, correction)
        tap("curated")
        XCTAssertTrue(app.buttons["detail-a002"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["detail-a004"].exists, "Quiet feedback should change the unlocked pick")
        tap("select-a002")
        capture("12-library")
        let export = app.buttons["exportSelection"].firstMatch
        XCTAssertTrue(export.label.contains("selected"))
        tap("select-a002")
        tap("toggle-a002")
        XCTAssertEqual(export.label, "Export 1 selected")
        tap("exportSelection")
        XCTAssertTrue(app.staticTexts["1 selected"].waitForExistence(timeout: 5))
        capture("04-export")
        tap("sharePicks")
        tap("confirmShare")
        XCTAssertTrue(app.descendants(matching: .any)["nativeShare"].waitForExistence(timeout: 30))
    }
}
