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
        app.launch()
        preferenceRow(showing: "Staging").tap()
        let direct = button("OpenAI")
        XCTAssertTrue(direct.waitForExistence(timeout: 5))
        direct.tap()
        let manage = button("Manage service keys")
        XCTAssertTrue(manage.waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields.firstMatch.exists)
        manage.tap()
        XCTAssertTrue(app.secureTextFields["OpenAI API key"].firstMatch.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(preferenceRow(showing: "OpenAI").isHittable)
    }
}
