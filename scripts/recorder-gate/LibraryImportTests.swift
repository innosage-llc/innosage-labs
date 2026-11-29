import XCTest

final class LibraryImportTests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "co.innosage.labs.airecorder")
    let tone = "Labs146Tone"
    let forged = "Labs146Forged"

    override func setUpWithError() throws {
        continueAfterFailure = false
        app.launchEnvironment["RECORDER_LIBRARY_OFFLINE_RUN"] = UUID().uuidString
        if name.contains("testCancelRepeatAndReject") {
            app.launchEnvironment["RECORDER_OBSERVE_PICKER_BUSY"] = "1"
        }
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

    // Sample the empty Library gutter outside the native toolbar and tab buttons.
    // App screenshots use device pixels; crop before converting each pixel to sRGB.
    private func assertContinuousLibrarySurface(_ screenshot: XCUIScreenshot) throws {
        let image = try XCTUnwrap(screenshot.image.cgImage)
        func rgb(_ x: CGFloat, _ y: CGFloat) throws -> [UInt8] {
            let rect = CGRect(x: floor(x * CGFloat(image.width)), y: floor(y * CGFloat(image.height)),
                              width: 1, height: 1)
            let sample = try XCTUnwrap(image.cropping(to: rect))
            let context = try XCTUnwrap(CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8,
                                                  bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(sample, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
            return Array(UnsafeBufferPointer(start: bytes, count: 3))
        }
        for x: CGFloat in [0.02, 0.98] {
            let page = try rgb(x, 0.50)
            for y: CGFloat in [0.04, 0.11, 0.96] {
                XCTAssertEqual(try rgb(x, y), page, "Library background changes at (\(x), \(y))")
            }
        }
    }

    func testCancelRepeatAndReject() throws {
        XCTAssertEqual(app.buttons.matching(identifier: "Import audio").count, 1)
        XCTAssertEqual(action.label, "Import audio")
        XCTAssertTrue(action.isEnabled && action.isHittable)
        let screenshot = app.screenshot()
        try assertContinuousLibrarySurface(screenshot)
        let picture = XCTAttachment(screenshot: screenshot)
        picture.name = "Library import toolbar"
        picture.lifetime = .keepAlways
        add(picture)
        action.doubleTap()
        let busy = app.buttons.matching(NSPredicate(format: "label == %@", "Importing audio")).firstMatch
        XCTAssertTrue(busy.waitForExistence(timeout: 3), app.debugDescription)
        XCTAssertFalse(busy.isEnabled)
        let cancel = app.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        cancel.tap()
        XCTAssertTrue(action.waitForExistence(timeout: 6))
        select(forged)
        XCTAssertTrue(matching("Choose an M4A containing an MP4 audio track.").waitForExistence(timeout: 8))
        XCTAssertFalse(matching(forged, .button).exists)
        select("Labs146Damaged")
        XCTAssertTrue(matching("Choose an M4A containing an MP4 audio track.").waitForExistence(timeout: 8))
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

    func testColdPlayback() {
        let row = matching(tone, .button)
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        row.tap()
        let play = matching("Play " + tone, .button)
        XCTAssertTrue(play.waitForExistence(timeout: 8), app.debugDescription)
        play.tap()
        XCTAssertTrue(matching("Pause " + tone, .button).waitForExistence(timeout: 4))
    }
}
