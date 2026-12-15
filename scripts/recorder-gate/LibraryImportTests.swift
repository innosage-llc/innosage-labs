import XCTest

final class LibraryImportTests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "co.innosage.labs.airecorder")
    let tone = "Labs146Tone"
    let forged = "Labs146Forged"

    override func setUpWithError() throws {
        continueAfterFailure = false
        app.launchEnvironment["RECORDER_LIBRARY_OFFLINE_RUN"] = UUID().uuidString
        app.launch()
        let tab = app.buttons.matching(NSPredicate(format: "label IN %@", ["Library", "folder"])).firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 12))
        tab.tap()
    }

    var action: XCUIElement { app.buttons["Import audio"] }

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
        XCTAssertEqual(app.buttons.matching(identifier: "Import audio").count, 1)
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
    }

    func testMovieImports() {
        for name in ["Labs146Movie", "Labs146Clip"] {
            select(name)
            XCTAssertTrue(matching(name, .button).waitForExistence(timeout: 10), app.debugDescription)
        }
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
        for label in ["Smaller video", "Create smaller video"] {
            let button = app.buttons[label].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 6))
            button.tap()
        }
        XCTAssertTrue(matching("Smaller MP4", .staticText).waitForExistence(timeout: 45))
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
