import XCTest

final class SettingsPreferenceTests: XCTestCase {
    func testDefaultSurvivesRelaunch() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "co.innosage.labs.airecorder")
        func button(_ label: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        }
        func preferenceRow(showing service: String) -> XCUIElement {
            app.buttons["Settings"].firstMatch.tap()
            let preference = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND (label CONTAINS %@ OR value CONTAINS %@)",
                "Transcription service", service, service)).firstMatch
            XCTAssertTrue(preference.waitForExistence(timeout: 5), "Settings needs a service preference row")
            return preference
        }
        func tapNearLeadingEdge(_ row: XCUIElement) {
            XCTAssertLessThanOrEqual(row.frame.minX, 18)
            XCTAssertGreaterThanOrEqual(row.frame.width, app.frame.width - 38)
            XCTAssertGreaterThanOrEqual(row.frame.height, 44)
            row.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5)).tap()
        }
        app.launch()
        tapNearLeadingEdge(preferenceRow(showing: "Staging"))
        let direct = button("OpenAI")
        XCTAssertTrue(direct.waitForExistence(timeout: 5))
        tapNearLeadingEdge(direct)
        let manage = button("Manage service keys")
        XCTAssertTrue(manage.waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields.firstMatch.exists)
        tapNearLeadingEdge(manage)
        XCTAssertTrue(app.secureTextFields["OpenAI API key"].firstMatch.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(preferenceRow(showing: "OpenAI").isHittable)
    }
}
