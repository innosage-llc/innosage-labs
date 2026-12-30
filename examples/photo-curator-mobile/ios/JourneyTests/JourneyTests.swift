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

    private func checkAudioRecipient(live: Bool) {
        let recipient = app.staticTexts["audioRecipient"]
        XCTAssertTrue(recipient.waitForExistence(timeout: 8))
        XCTAssertTrue(recipient.label.contains("Mac gets up to 6 seconds of playable audio per request"))
        XCTAssertTrue(recipient.label.contains(live ? "OpenAI gets measured sound levels only" :
                                                "No audio or levels go to OpenAI"))
        let audio = app.switches["audioOptIn"].firstMatch
        XCTAssertTrue(audio.label.contains("Mac"), "Audio permission must name the Mac")
        XCTAssertEqual(audio.value as? String, "0")
    }

    private func reveal(_ item: XCUIElement) {
        XCTAssertTrue(item.waitForExistence(timeout: 10))
        for _ in 0..<24 {
            let frame = item.frame
            if item.isHittable && frame.midY < app.frame.height * 0.90 && frame.midY > 100 { return }
            let up = frame.midY > app.frame.height * 0.5
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: up ? 0.75 : 0.4))
            let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: up ? 0.4 : 0.75))
            from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.1)
        }
        XCTAssertTrue(item.isHittable)
    }

    func testHostedWelcomeConfigured() throws {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let hosted = app.buttons["hostedWelcome"]
        reveal(hosted)
        XCTAssertTrue(hosted.isEnabled)
        hosted.tap()
        let field = app.secureTextFields["inviteCode"]
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["claimInvite"].isEnabled)
        field.tap()
        field.typeText(String(repeating: "a", count: 42))
        XCTAssertFalse(app.buttons["claimInvite"].isEnabled)
        field.typeText("a")
        XCTAssertTrue(app.buttons["claimInvite"].isEnabled)
        field.typeText("a")
        XCTAssertFalse(app.buttons["claimInvite"].isEnabled)
        // Never transmit an invite in this UI-only configuration test.
        app.buttons["Close"].tap()
        XCTAssertFalse(app.buttons["scan"].exists)
        XCTAssertFalse(app.buttons["pastePairing"].exists)
    }

    func testHostedWelcomeUnconfigured() throws {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let hosted = app.buttons["hostedWelcome"]
        reveal(hosted)
        XCTAssertFalse(hosted.isEnabled)
        XCTAssertTrue(app.staticTexts["Private beta is not configured in this build."].exists)
        XCTAssertFalse(app.buttons["claimInvite"].exists)
        reveal(app.buttons["scan"])
        XCTAssertTrue(app.buttons["scan"].isEnabled)
    }

    func testAccessibleSetup() throws {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        if app.buttons["hostedWelcome"].isEnabled {
            reveal(app.buttons["hostedWelcome"])
            XCTAssertFalse(app.buttons["scan"].exists)
            capture("23-large-scan")
            tap("hostedWelcome")
            let field = app.secureTextFields["inviteCode"]
            reveal(field)
            capture("24-large-paste")
            // Form loads its remaining rows as they approach the viewport.
            let accept = app.buttons["claimInvite"]
            for _ in 0..<4 where !accept.exists || !app.frame.intersects(accept.frame) {
                app.swipeUp()
            }
            XCTAssertTrue(accept.waitForExistence(timeout: 5))
            XCTAssertTrue(app.frame.intersects(accept.frame))
            XCTAssertFalse(accept.isEnabled)
            app.terminate()
            return
        }
        let scan = app.buttons["scan"]
        reveal(scan)
        XCTAssertTrue(scan.isEnabled)
        capture("23-large-scan")
        let paste = app.buttons["pastePairing"]
        reveal(paste)
        XCTAssertTrue(app.frame.intersects(paste.frame))
        let help = app.staticTexts["clipboardHelp"]
        XCTAssertTrue(help.label.contains("Universal Clipboard"))
        reveal(help)
        capture("24-large-paste")
        app.terminate()
    }

    func testAccessibleConsent() throws {
        continueAfterFailure = false
        app.launchArguments = ["-weekend-fixture", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        tap("lastWeekend")
        let start = app.buttons["startReview"]
        XCTAssertTrue(start.waitForExistence(timeout: 12))
        XCTAssertFalse(start.isEnabled)
        let ai = app.switches["allowAI"].firstMatch
        let audio = app.switches["audioOptIn"].firstMatch
        checkAudioRecipient(live: true)
        XCTAssertEqual(ai.value as? String, "0")
        reveal(ai)
        capture("19-large-ai")
        ai.tap()
        XCTAssertTrue(start.isEnabled)
        let disclosure = app.staticTexts["audioRecipient"]
        XCTAssertGreaterThan(disclosure.frame.height, 100)
        reveal(disclosure)
        capture("20-large-samples")
        reveal(audio)
        capture("21-large-audio")
        audio.tap()
        XCTAssertEqual(audio.value as? String, "1")
        audio.tap()
        XCTAssertEqual(audio.value as? String, "0")
        reveal(start)
        let cancel = app.buttons["declineReview"]
        reveal(cancel)
        capture("22-large-cancel")
        cancel.tap()
        XCTAssertFalse(app.buttons["openLatest"].exists)
        app.terminate()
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
        checkAudioRecipient(live: true)
        capture("17-recipient")
        app.swipeUp()
        consent.tap()
        capture("18-limit")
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

    func testRecovery() throws {
        continueAfterFailure = false
        app.launchArguments = ["-weekend-fixture", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        tap("openLatest")
        let retry = app.buttons["retryCreate"]
        XCTAssertTrue(retry.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["withdrawUnconfirmed"].exists)
        capture("25-interrupted")
        tap("retryCreate")
        let allow = app.switches["allowAI"].firstMatch
        let start = app.buttons["startReview"]
        reveal(allow)
        allow.tap()
        checkAudioRecipient(live: true)
        reveal(start)
        XCTAssertTrue(start.isEnabled)
        capture("26-opt-out")
        start.tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["withdrawUnconfirmed"].exists)
        app.terminate()
        app.launch()
        tap("openLatest")
        tap("retryCreate")
        reveal(allow)
        allow.tap()
        XCTAssertFalse(app.switches["audioOptIn"].firstMatch.exists)
        tap("startReview")
        tap("retryCreate")
        XCTAssertTrue(app.staticTexts["complete"].waitForExistence(timeout: 15))
        tap("sound")
        let audio = app.switches["audioConsent"].firstMatch
        reveal(audio)
        XCTAssertEqual(audio.value as? String, "0")
        audio.tap()
        tap("allowAudio")
        XCTAssertTrue(app.staticTexts["insufficientCredit"].waitForExistence(timeout: 10))
        tap("declineReview")
        tap("sound")
        reveal(audio)
        XCTAssertEqual(audio.value as? String, "0")
        tap("closeSound")
        app.terminate()
        app.launch()
        tap("lastWeekend")
        let credit = app.staticTexts["insufficientCredit"]
        reveal(credit)
        XCTAssertTrue(credit.label.contains("0.53") && credit.label.contains("0.54"))
        reveal(allow)
        allow.tap()
        XCTAssertFalse(start.isEnabled)
        capture("27-balance")
        tap("checkBalance")
        wait(for: [expectation(for: NSPredicate(format: "value == '0'"), evaluatedWith: allow)], timeout: 8)
        XCTAssertFalse(start.isEnabled)
        tap("declineReview")
        XCTAssertFalse(app.buttons["openReview"].exists)
        tap("connection")
        tap("revoke")
        tap("confirmRevoke")
        XCTAssertTrue(app.buttons["scanFixture"].waitForExistence(timeout: 10))
        app.terminate()
    }

    func testHostedSelectionToShare() throws {
        continueAfterFailure = false
        app.launchArguments = ["-hosted-review-fixture", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        // Lazy rows in the permission, review and comparison views can be
        // multiple screens apart at maximum Dynamic Type.
        func scrollTo(_ item: XCUIElement, towardTop: Bool = false, aboveBar: Bool = false) {
            func visible() -> Bool {
                guard item.exists && item.isHittable else { return false }
                // XCTest may report a partially obscured cell as hittable
                // even though tapping its center activates the sticky bar.
                guard aboveBar else { return true }
                let bar = app.buttons["curated"]
                return bar.exists && item.frame.midY < bar.frame.minY - 8
            }
            for _ in 0..<18 {
                if visible() { return }
                let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: towardTop ? 0.3 : 0.62))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: towardTop ? 0.62 : 0.3))
                start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.1)
            }
            if !visible() { capture("scroll-failure") }
            XCTAssertTrue(visible(), item.description)
        }
        let start = ProcessInfo.processInfo.systemUptime
        app.launch()
        XCTAssertTrue(app.buttons["hostedWelcome"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["scan"].exists)
        capture("28-invite")
        tap("hostedWelcome")
        let field = app.secureTextFields["inviteCode"]
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        XCTAssertFalse(app.secureTextFields["ownKey"].exists)
        field.tap()
        field.typeText(String(repeating: "a", count: 43))
        let accept = app.buttons["claimInvite"]
        if !accept.exists || !accept.isHittable {
            if app.keyboards.firstMatch.exists { field.typeText("\n") }
            for _ in 0..<5 where !accept.exists || !accept.isHittable { app.swipeUp() }
        }
        tap("claimInvite")
        let choose = app.buttons["lastWeekend"]
        XCTAssertTrue(choose.waitForExistence(timeout: 12))
        wait(for: [expectation(for: NSPredicate(format: "enabled == 1"), evaluatedWith: choose)], timeout: 12)
        let ready = ProcessInfo.processInfo.systemUptime
        tap("lastWeekend")
        XCTAssertTrue(app.buttons["confirmSelection"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["confirmSelection"].isEnabled)
        for _ in 0..<4 where !app.buttons["choose-a001"].exists { app.swipeUp() }
        tap("choose-a001")
        tap("choose-a002")
        capture("29-selection")
        tap("confirmSelection")
        let allow = app.switches["allowAI"].firstMatch
        reveal(allow)
        XCTAssertEqual(allow.value as? String, "0")
        XCTAssertFalse(app.buttons["startReview"].isEnabled)
        XCTAssertEqual(app.switches["audioOptIn"].firstMatch.value as? String, "0")
        capture("30-permission")
        allow.tap()
        reveal(app.buttons["startReview"])
        let approved = ProcessInfo.processInfo.systemUptime
        tap("startReview")
        // The loopback gateway lost the final acknowledgement after accepting the upload.
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 30))
        XCTAssertTrue(alert.staticTexts.containing(NSPredicate(format: "label CONTAINS 'saved on this iPhone'")).firstMatch.exists)
        let interrupted = ProcessInfo.processInfo.systemUptime
        capture("31-interruption")
        alert.buttons["OK"].tap()
        scrollTo(app.buttons["refresh"])
        tap("refresh")
        XCTAssertTrue(app.buttons["curated"].waitForExistence(timeout: 15))
        scrollTo(app.staticTexts["complete"], towardTop: true)
        let result = ProcessInfo.processInfo.systemUptime
        capture("32-result")
        let similar = app.segmentedControls.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Similar'")).firstMatch
        scrollTo(similar, aboveBar: true)
        similar.tap()
        XCTAssertTrue(similar.isSelected)
        scrollTo(app.buttons["detail-a001"], aboveBar: true)
        tap("detail-a001")
        capture("33-compare")
        scrollTo(app.buttons["replaceFirst"])
        tap("replaceFirst")
        tap("confirmReplacement")
        let marker = app.descendants(matching: .any)["manualPick"]
        func showLock() {
            XCTAssertTrue(app.buttons["output"].waitForExistence(timeout: 15))
            XCTAssertTrue(app.buttons["curated"].waitForExistence(timeout: 10))
            if !marker.waitForExistence(timeout: 2) { scrollTo(marker, towardTop: true) }
            XCTAssertTrue(marker.waitForExistence(timeout: 15))
        }
        func reopen() {
            app.terminate()
            app.launch()
            XCTAssertTrue(app.buttons["connection"].waitForExistence(timeout: 15))
            scrollTo(app.buttons["openLatest"])
            tap("openLatest")
            showLock()
        }
        showLock()
        XCTAssertTrue(marker.label.contains("a002"))
        let correction = marker.label
        reopen()
        XCTAssertEqual(marker.label, correction)
        scrollTo(marker, aboveBar: true)
        capture("34-reopened")
        tap("curated")
        tap("exportSelection")
        XCTAssertTrue(app.staticTexts["1 selected"].waitForExistence(timeout: 8))
        tap("sharePicks")
        tap("confirmShare")
        XCTAssertTrue(app.descendants(matching: .any)["nativeShare"].waitForExistence(timeout: 25))
        // UIKit can present the empty container several seconds before loading actions.
        let controls = app.descendants(matching: .any).matching(
            NSPredicate(format: "label IN %@", ["Copy", "Copy Photo", "Save Image", "Save to Files", "AirDrop", "Options"]))
        let deadline = Date().addingTimeInterval(25)
        while Date() < deadline && !controls.allElementsBoundByIndex.contains(where: { $0.isHittable }) {
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        }
        XCTAssertTrue(controls.allElementsBoundByIndex.contains(where: { $0.isHittable }), "Loaded system share actions")
        capture("35-share")
        reopen() // Do not choose a destination.
        app.swipeUp()
        scrollTo(app.buttons["deleteReview"], aboveBar: true)
        tap("deleteReview")
        tap("confirmDelete")
        XCTAssertTrue(app.buttons["connection"].waitForExistence(timeout: 12))
        XCTAssertFalse(app.buttons["openLatest"].exists)
        tap("connection")
        scrollTo(app.buttons["revoke"])
        tap("revoke")
        tap("confirmRevoke")
        XCTAssertTrue(app.buttons["hostedWelcome"].waitForExistence(timeout: 10))
        app.terminate()
        let durations = ["launchToReadyMs": Int((ready - start) * 1000),
                         "launchToResultMs": Int((result - start) * 1000),
                         "approvalToResultMs": Int((result - approved) * 1000),
                         "recoveryMs": Int((result - interrupted) * 1000)]
        let data = try JSONEncoder().encode(durations)
        let metrics = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
        metrics.name = "HostedTiming"
        metrics.lifetime = .keepAlways
        add(metrics)
    }

    func testWeekend() throws {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.buttons["hostedWelcome"].waitForExistence(timeout: 8))
        XCTAssertEqual(app.buttons["scan"].exists, !app.buttons["hostedWelcome"].isEnabled)
        XCTAssertEqual(app.buttons["pastePairing"].exists, !app.buttons["hostedWelcome"].isEnabled)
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
        checkAudioRecipient(live: false)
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
