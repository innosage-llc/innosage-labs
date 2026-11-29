import XCTest

final class SettingsPreferenceTests: XCTestCase {
    func testDefaultSurvivesRelaunch() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "co.innosage.labs.airecorder")
        func button(_ label: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        }
        func enterSettings() {
            app.buttons["Settings"].firstMatch.tap()
            let preference = button("Transcription service")
            XCTAssertTrue(preference.waitForExistence(timeout: 5), "Settings needs a service preference row")
            preference.tap()
        }
        app.launch()
        enterSettings()
        let direct = button("OpenAI")
        XCTAssertTrue(direct.waitForExistence(timeout: 5))
        direct.tap()
        let manage = button("Manage service keys")
        XCTAssertTrue(manage.waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields.firstMatch.exists)
        manage.tap()
        XCTAssertTrue(app.secureTextFields.firstMatch.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        app.buttons["Settings"].firstMatch.tap()
        let saved = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "OpenAI")).firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 5), "Settings must show the persisted default after a cold launch")
    }
}
