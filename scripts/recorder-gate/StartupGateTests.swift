import XCTest

// Attach to the normal launch; never launch/activate, capture or request input.
final class StartupGateTests: XCTestCase {
    // App screenshots use device pixels; crop before converting each pixel to sRGB.
    private func assertContinuousTabSurface(_ screenshot: XCUIScreenshot) throws {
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
                XCTAssertEqual(try rgb(x, y), page, "Tab background changes at (\(x), \(y))")
            }
        }
    }

    func testRecordHome() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "co.innosage.labs.airecorder")
        let env = ProcessInfo.processInfo.environment
        let launched = try XCTUnwrap(Double(env["LABS85_LAUNCH_UPTIME"] ?? ""))
        let ready = app.buttons["Start recording"].firstMatch
        var window = StabilityWindow(launchedAt: launched)
        var announced = false
        while true {
            let started = ProcessInfo.processInfo.systemUptime
            let foreground = app.state == .runningForeground
            let visible = ready.exists && ready.isHittable
            let completed = ProcessInfo.processInfo.systemUptime
            let complete = try window.record(started: started, completed: completed, foreground: foreground, ready: visible)
            if window.readyAt != nil && !announced { print("LABS85_READY"); announced = true }
            if complete { break } // only a successful completing query ends the window
            Thread.sleep(forTimeInterval: 0.1)
        }
        let readyAt = try XCTUnwrap(window.readyAt)
        let responseStarted = ProcessInfo.processInfo.systemUptime
        app.buttons["Library"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["No recordings yet"].waitForExistence(timeout: 2))
        let importActions = app.buttons.matching(identifier: "Add recordings")
        XCTAssertEqual(importActions.count, 1)
        XCTAssertTrue(importActions.firstMatch.isHittable)
        XCTAssertGreaterThanOrEqual(importActions.firstMatch.frame.height, 48)
        XCTAssertFalse(app.buttons["Import files"].exists)
        app.buttons["Record"].firstMatch.tap()
        XCTAssertTrue(ready.waitForExistence(timeout: 2) && ready.isHittable)
        XCTAssertEqual(app.state, .runningForeground)
        XCTAssertLessThanOrEqual(ProcessInfo.processInfo.systemUptime - responseStarted, 10, "Responsiveness deadline")
        let recordScreen = app.screenshot()
        try assertContinuousTabSurface(recordScreen)
        let screenshot = XCTAttachment(screenshot: recordScreen)
        screenshot.name = "Record home after stability and navigation"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        // Exact sample times are retained in xctest.log and parsed by the host.
        let samples = window.completedAt.filter { $0 >= readyAt }.map { ($0 - launched) * 1000 }
        let data = try JSONSerialization.data(withJSONObject: ["ready_ms": (readyAt-launched)*1000, "stable_ms": window.stableDuration*1000, "max_gap_ms": window.maxGap*1000, "observed_max_gap_ms": window.maxObservedGap*1000, "samples_ms": samples])
        print("LABS85_OBSERVATION_JSON \(String(decoding: data, as: UTF8.self))")
    }
}

// Focused internal, camera-enabled Simulator test. Capture with simctl recordVideo;
// the frame check uses the settled screenshot and bounds, not XCTest's idle timing.
extension StartupGateTests {
    func testRecordTabCameraEntries() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "co.innosage.labs.airecorder")
        app.launch()
        let add = app.buttons["Add camera"].firstMatch
        let shutter = app.buttons["Start recording"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 10), "Use the internal camera-enabled build")
        for tab in ["Library", "Settings", "Library", "Settings", "Library", "Settings"] {
            app.buttons[tab].firstMatch.tap()
            XCTAssertFalse(add.exists)
            app.buttons["Record"].firstMatch.tap()
            XCTAssertTrue(add.waitForExistence(timeout: 3) && add.isHittable)
            XCTAssertEqual(add.frame.midX, shutter.frame.midX, accuracy: 1)
            XCTAssertLessThan(add.frame.width, app.frame.width * 0.9, "Keep the visible button compact")
            XCTAssertGreaterThanOrEqual(add.frame.height, 44)
        }
        print("CAMERA_TAB_RECTS screen=\(app.frame) shutter=\(shutter.frame) camera=\(add.frame)")
        let reference = XCTAttachment(screenshot: app.screenshot())
        reference.name = "Settled Record tab"
        reference.lifetime = .keepAlways
        self.add(reference)
    }
}
