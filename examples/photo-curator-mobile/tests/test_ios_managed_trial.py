"""Offline native-source boundaries complementary to the Swift contract tests."""
from pathlib import Path
import unittest


APP = Path(__file__).resolve().parents[1] / "ios" / "App"


class ManagedTrialNativeSource(unittest.TestCase):
    def test_hosted_service_has_no_personal_key_or_funding_control(self):
        source = (APP / "WeekendApp.swift").read_text()
        sheet = source.split("struct AIServiceSheet: View {", 1)[1]
        hosted, self_host = sheet.split("} else if let status = app.serviceStatus {", 1)
        self.assertIn("if endpoint.hosted {", hosted)
        for prohibited in ('SecureField(', 'app.changeService(', '"ownKey"', '"saveOwnKey"'):
            self.assertNotIn(prohibited, hosted)
            self.assertIn(prohibited, self_host)
        self.assertNotIn("Use trial credits", sheet)
        self.assertIn("not a provider invoice", source.lower())

    def test_hosted_transport_admission_precedes_encoding_and_network(self):
        source = (APP / "Connection.swift").read_text()
        check = source.split("func checkServiceRoute(", 1)[1].split("func send(", 1)[0]
        self.assertIn("if endpoint.hosted", check)
        self.assertIn('path != "/v3/credentials"', check)
        self.assertIn('path != "/v3/funding"', check)
        self.assertIn("!(body is Credential)", check)
        self.assertIn("!(body is FundingSelection)", check)
        send = source.split("func send(", 1)[1]
        self.assertLess(send.index("try checkServiceRoute"), send.index("try endpoint.checkedURL()"))
        self.assertLess(send.index("try checkServiceRoute"), send.index("JSONEncoder()"))
        self.assertLess(send.index("try checkServiceRoute"), send.index("URLSession("))

    def test_hosted_consent_never_uses_individual_limits(self):
        source = (APP / "WeekendApp.swift").read_text()
        for legacy in ("one lifetime review", "two paid AI turns", "trial credits", "reset the trial"):
            self.assertNotIn(legacy, source)
        self.assertIn("if let budget = budget.local", source)
        self.assertIn("if let terms = app.connection?.budget?.local", source)
        wire = (APP / "Wire.swift").read_text()
        self.assertIn("openai-luna-medium-sponsored-1", wire)
        self.assertIn("guard !hosted, limits.holdCents == 54", wire)
        self.assertIn("guard hosted, terms.policy == Self.sponsoredPolicy", wire)
        connection = (APP / "Connection.swift").read_text()
        self.assertIn("try terms.validate(hosted: endpoint.hosted)", connection)
        self.assertIn("try limits.validate(hosted: endpoint.hosted)", connection)
        curator = (APP / "Curator.swift").read_text()
        self.assertIn("try terms.validate(hosted: phone.endpoint.hosted)", curator)
        self.assertIn("try budget.validate(hosted: connection.endpoint.hosted)", curator)
        self.assertIn("Failure.http(code).description(hosted: phone.endpoint.hosted)", curator)

    def test_managed_funding_checked_and_never_changed_by_hosted_app(self):
        source = (APP / "Curator.swift").read_text()
        mutation = source.split("func changeService(", 1)[1].split("private func disconnect", 1)[0]
        self.assertIn("!phone.endpoint.hosted", mutation)
        self.assertLess(mutation.index("!phone.endpoint.hosted"), mutation.index("phone.api.service"))
        status = source.split("private func currentBudget(", 1)[1].split("private func authorized(", 1)[0]
        self.assertIn("try status.validate(hosted: phone.endpoint.hosted)", status)
        self.assertIn("else if phone.endpoint.hosted { throw Failure.unsafe }", status)
        self.assertLess(status.index("try status.validate"), status.index("try await requestBudget"))
        # Withdrawal/deletion do not depend on new work authorization.
        delete = source.split("func delete()", 1)[1].split("func shareReport()", 1)[0]
        for prohibited in ("serviceBlocked", "authorized(", "grants[review.id])"):
            self.assertNotIn(prohibited, delete)
        self.assertIn("connection.api.remove(review.id)", delete)
        self.assertIn('if command.needsConsent {', source)
        self.assertIn('action.action == "audio" && action.enabled == false', source)


if __name__ == "__main__":
    unittest.main()
