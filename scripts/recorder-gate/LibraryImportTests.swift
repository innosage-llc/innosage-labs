import XCTest

final class LibraryImportTests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "co.innosage.labs.airecorder")
    let tone = "Labs146Tone"
    let forged = "Labs146Forged"

    override func setUpWithError() throws {
        continueAfterFailure = false
        launchLibrary()
    }

    private func launchLibrary() {
        app.launchEnvironment["RECORDER_LIBRARY_OFFLINE_RUN"] = UUID().uuidString
        app.launch()
        let tab = app.buttons.matching(NSPredicate(format: "label IN %@", ["Library", "folder"])).firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 12))
        tab.tap()
    }

    var addRecordings: XCUIElement { app.buttons["Add recordings"] }
    var importFiles: XCUIElement { app.buttons["Import files"] }

    var action: XCUIElement {
        app.buttons.matching(NSPredicate(format: "label IN %@", ["Add recordings", "Import files"])).firstMatch
    }

    func matching(_ text: String, _ type: XCUIElement.ElementType = .any) -> XCUIElement {
        app.descendants(matching: type).matching(NSPredicate(format: "label BEGINSWITH[c] %@", text)).firstMatch
    }

    func select(_ filename: String) {
        action.tap()
        let file = matching(filename)
        if !file.waitForExistence(timeout: 2) {
            let browse = app.buttons["Browse"].firstMatch
            if browse.exists { browse.tap() }
            let local = matching("On My iPhone")
            if local.waitForExistence(timeout: 2) { local.tap() }
        }
        XCTAssertTrue(file.waitForExistence(timeout: 8), app.debugDescription)
        file.tap()
        let open = app.buttons["Open"].firstMatch
        if open.waitForExistence(timeout: 1), open.isEnabled { open.tap() }
    }

    func testCancelRepeatAndReject() {
        XCTAssertEqual(app.buttons.matching(identifier: "Add recordings").count, 1)
        XCTAssertFalse(importFiles.exists)
        XCTAssertTrue(action.isHittable)
        let picture = XCTAttachment(screenshot: app.screenshot())
        picture.name = "Library import toolbar"
        picture.lifetime = .keepAlways
        add(picture)
        action.doubleTap()
        let cancel = app.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        cancel.tap()
        XCTAssertTrue(action.waitForExistence(timeout: 6))
        XCTAssertFalse(matching("Import cancelled").exists)
        select("Labs146Bad")
        XCTAssertTrue(matching("Choose a playable audio-only M4A file.").waitForExistence(timeout: 8))
        select(forged)
        XCTAssertTrue(matching("Choose a playable audio-only M4A file.").waitForExistence(timeout: 8))
        XCTAssertFalse(matching(forged, .button).exists)
        select("Labs146Damaged")
        XCTAssertTrue(matching("Choose a playable audio-only M4A file.").waitForExistence(timeout: 8))
        XCTAssertFalse(matching("Labs146Damaged", .button).exists)
    }

    func testFailedSave() {
        select(tone)
        XCTAssertTrue(matching("Could not import the audio.").waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertFalse(matching(tone, .button).exists)
    }

    func testRetry() {
        select(tone)
        XCTAssertTrue(matching(tone, .button).waitForExistence(timeout: 8), app.debugDescription)
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", tone)).count, 1)
        XCTAssertFalse(addRecordings.exists)
        XCTAssertTrue(importFiles.isHittable)
        XCTAssertGreaterThanOrEqual(importFiles.frame.width, 48)
        XCTAssertGreaterThanOrEqual(importFiles.frame.height, 48)
    }

    func testMovieImports() {
        for name in ["Labs146Movie", "Labs146Clip"] {
            select(name)
            XCTAssertTrue(matching(name, .button).waitForExistence(timeout: 10), app.debugDescription)
        }
    }

    private func openSmallerSettings(_ filename: String) throws {
        let source = matching(filename + ", Video recording", .button)
        try XCTSkipUnless(source.waitForExistence(timeout: 5), "Requires the internal video fixture " + filename)
        source.tap()
        let menu = app.buttons["More recording actions"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 6))
        menu.tap()
        let smaller = app.buttons["Smaller video"].firstMatch
        XCTAssertTrue(smaller.waitForExistence(timeout: 6))
        smaller.tap()
    }

    private func startConversion() {
        let create = app.buttons["Create smaller video"].firstMatch
        XCTAssertTrue(create.waitForExistence(timeout: 6))
        create.tap()
    }

    private func capture(_ name: String) {
        // Wait for the system foreground transition before capturing the evidence.
        sleep(1)
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    // Use a short, already compact HEVC movie. Neither Balanced nor Smaller file can shrink it.
    func testNoSmallerCopyAlert() throws {
        try openSmallerSettings("LabsCompact.mp4")
        startConversion()
        let alert = app.alerts["No copy saved"].firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 45))
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Your original video is unchanged'")).firstMatch.exists)
        XCTAssertEqual(app.alerts.count, 1)
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(alert.buttons["Back to settings"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(app.alerts.count, 1)
        capture("No copy saved")
        alert.buttons["Back to settings"].tap()
        XCTAssertTrue(app.buttons["Create smaller video"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(app.buttons["Create smaller video"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(app.alerts.count, 0)
        app.descendants(matching: .any)["Smaller file"].firstMatch.tap()
        startConversion()
        XCTAssertTrue(alert.waitForExistence(timeout: 45))
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'play or share'")).firstMatch.exists)
        XCTAssertFalse(alert.buttons["Select Smaller file"].exists)
        alert.buttons["OK"].tap()
        app.buttons["Back to video"].firstMatch.tap()
        app.buttons["Back to Library"].firstMatch.tap()
        XCTAssertTrue(matching("LabsCompact.mp4, Video recording", .button).waitForExistence(timeout: 5))
        XCTAssertFalse(matching("Smaller copy, Video recording", .button).exists)
    }

    func testCancelSmallerVideo() throws {
        try openSmallerSettings("LabsCancel.mp4")
        startConversion()
        let cancel = app.buttons["Cancel conversion"].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        cancel.tap()
        XCTAssertTrue(app.buttons["Create smaller video"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 8))
        XCTAssertEqual(app.alerts.count, 0)
        app.buttons["Back to video"].firstMatch.tap()
        app.buttons["Back to Library"].firstMatch.tap()
        XCTAssertFalse(matching("Smaller copy, Video recording", .button).exists)
    }

    // A middle-rate HEVC source that grows on Balanced but shrinks on Smaller file.
    func testSmallerFileAfterNoReduction() throws {
        try openSmallerSettings("LabsPreset.mp4")
        startConversion()
        let alert = app.alerts["No copy saved"].firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 45))
        alert.buttons["Select Smaller file"].tap()
        XCTAssertTrue(matching("Reduces fine detail", .staticText).waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Create smaller video"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(app.buttons["Cancel conversion"].exists)
        XCTAssertEqual(app.alerts.count, 0)
        startConversion()
        XCTAssertTrue(matching("Smaller MP4", .staticText).waitForExistence(timeout: 45))
        XCTAssertEqual(app.alerts.count, 0)
        app.buttons["Back to Library"].firstMatch.tap()
        let copies = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Smaller copy, Video recording'"))
        XCTAssertTrue(copies.firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 3))
        XCTAssertEqual(copies.count, 1)
        XCTAssertTrue(copies.firstMatch.label.contains("Just saved"))
        capture("Smaller file saved")

        app.terminate()
        launchLibrary()
        XCTAssertTrue(copies.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(copies.count, 1)
        XCTAssertTrue(matching("LabsPreset.mp4, Video recording", .button).exists)
        copies.firstMatch.tap()
        let play = app.buttons["Play video"].firstMatch
        XCTAssertTrue(play.waitForExistence(timeout: 6))
        if !play.isHittable { app.swipeUp() }
        play.tap()
        XCTAssertTrue(app.buttons["Pause video"].firstMatch.waitForExistence(timeout: 5))
        capture("Playback after relaunch")
    }

    // On a fresh internal Simulator, import a high-bitrate synthetic LabsSmallerSource.mp4
    // followed by 24 short LabsNewer.mp4 videos. The ordinary audio gate has neither.
    func testSmallerCopyVisibleOnReturn() throws {
        try XCTSkipUnless(matching("LabsNewer.mp4, Video recording", .button).waitForExistence(timeout: 5),
                          "Requires the scrolled video Library fixture")
        let source = matching("LabsSmallerSource.mp4, Video recording", .button)
        XCTAssertFalse(source.exists && source.isHittable)
        for _ in 0..<6 {
            if source.exists && source.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(source.exists && source.isHittable)
        source.tap()
        for label in ["More recording actions", "Smaller video", "Create smaller video"] {
            let button = app.buttons[label].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 6))
            button.tap()
        }
        XCTAssertTrue(matching("Smaller MP4", .staticText).waitForExistence(timeout: 45))
        XCTAssertEqual(app.alerts.count, 0)
        // Inspect the new copy for longer than the transient Library highlight.
        sleep(6)
        app.buttons["Back to Library"].firstMatch.tap()
        let copies = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Smaller copy, Video recording'"))
        let copy = copies.firstMatch
        XCTAssertTrue(copy.wait(for: \.isHittable, toEqual: true, timeout: 3))
        XCTAssertEqual(copies.count, 1)
        XCTAssertGreaterThanOrEqual(copy.frame.minY, action.firstMatch.frame.maxY)
        XCTAssertTrue(copy.label.contains("Just saved"))
        copy.tap()
        XCTAssertTrue(matching("Smaller MP4", .staticText).waitForExistence(timeout: 6))
    }

    func testColdPlayback() {
        let row = matching(tone, .button)
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        row.tap()
        let play = matching("Play " + tone, .button)
        XCTAssertTrue(play.waitForExistence(timeout: 8), app.debugDescription)
        play.tap()
        XCTAssertTrue(matching("Pause " + tone, .button).waitForExistence(timeout: 4))
        let advanced = app.descendants(matching: .any).matching(
            NSPredicate(format: "label MATCHES %@", "Elapsed 00:0[1-3]")
        ).firstMatch
        XCTAssertTrue(advanced.waitForExistence(timeout: 5), app.debugDescription)
    }
}
