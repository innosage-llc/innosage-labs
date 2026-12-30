"""All values here are invented, never copied from a release."""
import hashlib
import json
import plistlib
import re
import sys
import tempfile
import unittest
import zipfile
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from scripts.release import check, Hold, inspect_app, verify_export, public_signer_digest


def candidate():
    expected = dict(team="AAAAAAAAAA", bundle="org.example.trial", name="Fixture Trial",
                    display="Trial", locale="en-US", sku="DEMO-1", version="0.1.0", build="1",
                    app="123456", tester="owner", group="private", revision="a" * 40,
                    artwork="b" * 64, cloudDistributionCert=hashlib.sha256(b"existing").hexdigest())
    return dict(approved=expected, observed=expected.copy(), access=True, restricted=True,
                identityApproved=True, artworkApproved=True, conflict=False, nameConflict=False,
                signed=True, expires="2099-01-02", exportCleared=True, agreementsClear=True,
                mainVerified=True, reviewed=True, checks=True, backend=True, duplicate=False,
                distribution="app-store-connect", groups=[
                    dict(id="private", internal=True, automatic=False, members=["owner"]),
                    dict(id="default", internal=True, automatic=True, members=[])],
                defaultGroup="default", individual=[], publicLink=False, state="ready")


class Distribution(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "darwin", "requires the actual macOS codesign executable")
    def test_native_codesign_public_leaf(self):
        # No development account, signing key, provisioning change, or network
        # is needed to inspect an Apple-signed system executable.
        digest = public_signer_digest(Path("/usr/bin/codesign"))
        self.assertIsNotNone(re.fullmatch(r"[a-f0-9]{64}", digest))
        self.assertNotEqual(digest, hashlib.sha256(b"").hexdigest())

    def test_inventory_never_treats_missing_access_as_availability(self):
        candidate_identity = candidate()["approved"]
        proof = dict(proposal=candidate_identity, team=candidate_identity["team"], access=True,
                     nameConflict=False, conflict=False, skuConflict=False, agreementsClear=True)
        check(proof, "preflight")
        for bad in (dict(access=False), dict(team="OTHER"), dict(nameConflict=True), dict(conflict=True),
                    dict(skuConflict=True), dict(agreementsClear=False)):
            with self.assertRaises(Hold):
                check(proof | bad, "preflight")
        with self.assertRaises(Hold):
            check(proof, "upload")

    def test_correct_app_and_approvals(self):
        check(candidate(), "upload")
        for key in candidate()["approved"]:
            value = candidate()
            value["observed"][key] = "other"
            with self.subTest(key=key), self.assertRaises(Hold):
                check(value, "upload")
        for key in ("identityApproved", "artworkApproved", "signed", "access", "restricted",
                    "exportCleared", "agreementsClear", "mainVerified", "checks", "reviewed", "backend",
                    "duplicate", "conflict", "nameConflict", "publicLink"):
            for bad in (not candidate()[key], None, "yes"):
                with self.subTest(key=key, value=bad), self.assertRaises(Hold):
                    check(dict(candidate(), **{key: bad}), "upload")
        for delta in [dict(expires="2020-01-01"), dict(state="failed"), dict(state="processing"),
                      dict(distribution="enterprise"), dict(groups=[]), dict(individual=["other"])]:
            with self.assertRaises(Hold):
                check(candidate() | delta, "upload")

    def test_approved_source_cannot_clear_unrelated_compiled_artwork(self):
        values = candidate()["approved"]
        team = values["team"]
        entitlements = {"application-identifier": team + "." + values["bundle"],
                        "com.apple.developer.team-identifier": team, "beta-reports-active": True}
        profile = dict(TeamIdentifier=[team], ExpirationDate=datetime(2099, 1, 1), Entitlements=entitlements)
        info = dict(CFBundleIdentifier=values["bundle"], CFBundleDisplayName=values["display"],
                    CFBundleShortVersionString=values["version"], CFBundleVersion=values["build"],
                    CFBundleSupportedPlatforms=["iPhoneOS"], UIDeviceFamily=[1], MinimumOSVersion="18.0",
                    NSCameraUsageDescription="test", NSPhotoLibraryUsageDescription="test",
                    NSLocalNetworkUsageDescription="test", CFBundleExecutable="synthetic",
                    CFBundleIcons=dict(CFBundlePrimaryIcon=dict(
                        CFBundleIconName="AppIcon", CFBundleIconFiles=["AppIcon60x60"])))
        privacy = dict(NSPrivacyTracking=False, NSPrivacyTrackingDomains=[],
                       NSPrivacyCollectedDataTypes=[{}, {}, {}])
        expected = dict(AssetType="Icon Image", Name="AppIcon", PixelWidth=1024, PixelHeight=1024,
                        Scale=1, RenditionName="AppIcon.png", SHA1Digest="A" * 64)

        with tempfile.TemporaryDirectory() as tmp:
            art = Path(tmp) / "sample.png"
            Image.new("RGB", (1024, 1024), "green").save(art)
            values["artwork"] = hashlib.sha256(art.read_bytes()).hexdigest()
            app = Path(tmp) / "sample.app"
            app.mkdir()
            (app / "synthetic").touch()
            (app / "PrivacyInfo.xcprivacy").write_bytes(plistlib.dumps(privacy))
            (app / "Info.plist").write_bytes(plistlib.dumps(info))
            loose = "AppIcon60x60@2x.png"

            def synthetic(*args):
                if args[:2] == ("codesign", "--verify"):
                    return b""
                if args[:2] == ("codesign", "-d") and args[2].startswith("--extract-certificates="):
                    self.assertEqual(len(args), 4)
                    Path(args[2].split("=", 1)[1] + "0").write_bytes(b"existing")
                    return b""
                if args[:2] == ("codesign", "-d"):
                    return plistlib.dumps(entitlements)
                if args[:2] == ("security", "cms"):
                    return plistlib.dumps(profile)
                if args[:2] == ("xcrun", "actool"):
                    output = Path(args[args.index("--compile") + 1])
                    (output / loose).write_bytes(b"approved")
                    partial = Path(args[args.index("--output-partial-info-plist") + 1])
                    partial.write_bytes(plistlib.dumps({"CFBundleIcons": info["CFBundleIcons"]}))
                    return b""
                self.assertEqual(args[:2], ("xcrun", "assetutil"))
                return json.dumps([row if Path(args[-1]).parent == app else expected]).encode()

            with patch("scripts.release.run", side_effect=synthetic):
                row = expected
                (app / loose).write_bytes(b"approved")
                inspect_app(app, values, art)
                with self.assertRaisesRegex(Hold, "certificate"):
                    inspect_app(app, values | {"cloudDistributionCert": "0" * 64}, art)
                for row, data in [(dict(expected, Name="OtherIcon"), b"approved"),
                                  (dict(expected, SHA1Digest="B" * 64), b"approved"),
                                  (expected, b"wrong artwork")]:
                    (app / loose).write_bytes(data)
                    with self.subTest(icon=row["Name"], data=data), self.assertRaises(Hold):
                        inspect_app(app, values, art)

    def test_no_inherited_access_or_unexpected_groups(self):
        for i, delta in [(0, dict(id="another")), (0, dict(internal=False)), (0, dict(automatic=True)),
                         (0, dict(members=["owner", "guest"])), (1, dict(members=["guest"]))]:
            proof = candidate()
            proof["groups"][i].update(delta)
            with self.assertRaises(Hold):
                check(proof, "upload")

    def test_exact_cloud_export_rejects_wrong_profile_method_or_payload(self):
        options = dict(method="app-store-connect", destination="export", signingStyle="automatic",
                       teamID="AAAAAAAAAA", manageAppVersionAndBuildNumber=False,
                       testFlightInternalTestingOnly=False, uploadSymbols=True)
        with tempfile.TemporaryDirectory() as tmp:
            app, ipa = Path(tmp) / "Trial.app", Path(tmp) / "Trial.ipa"
            app.mkdir()
            binary = app / "Trial"
            binary.write_bytes(b"CANDIDATE")
            with zipfile.ZipFile(ipa, "w") as package:
                package.write(binary, "Payload/Trial.app/Trial")
            digest = hashlib.sha256(ipa.read_bytes()).hexdigest()
            def validate(opts, hash_value=digest):
                verify_export(opts, "AAAAAAAAAA", ipa, app, hash_value)
            validate(options)
            verify_export(options | dict(testFlightInternalTestingOnly=True), "AAAAAAAAAA", ipa, app, digest, internal=True)
            with self.assertRaises(Hold):
                verify_export(options, "AAAAAAAAAA", ipa, app, digest, internal=True)
            for wrong in [dict(destination="upload"), dict(signingStyle="manual"), dict(teamID="OTHERTEAM0"),
                          dict(method="release-testing"), dict(testFlightInternalTestingOnly=True),
                          dict(manageAppVersionAndBuildNumber=True), dict(uploadSymbols=1),
                          dict(signingCertificate="Apple Distribution"), dict(provisioningProfiles={})]:
                with self.subTest(wrong=wrong), self.assertRaises(Hold):
                    validate(options | wrong)
            with self.assertRaisesRegex(Hold, "IPA digest"):
                validate(options, "bad")
            binary.write_bytes(b"DIFFERENT")
            with self.assertRaisesRegex(Hold, "IPA app bytes"):
                validate(options)
            binary.write_bytes(b"CANDIDATE")
            with zipfile.ZipFile(ipa, "a") as package:
                package.writestr("Payload/Other.app/Other", b"EXTRA")
            with self.assertRaisesRegex(Hold, "IPA payload"):
                validate(options, hashlib.sha256(ipa.read_bytes()).hexdigest())

    def test_invalid_listing_in_both_sources_and_processing(self):
        for key, bad in [("bundle", "bad *"), ("build", "0"), ("display", ""), ("locale", "???"),
                         ("name", "a" * 31), ("sku", ""), ("team", "wrong"), ("artwork", "")]:
            proof = candidate()
            proof["approved"][key] = proof["observed"][key] = bad
            with self.assertRaises(Hold):
                check(proof, "upload")
        for state in ("failed", "processing", "ready", "uploaded"):
            with self.assertRaises(Hold):
                check(candidate() | dict(state=state), "available")
        verified = candidate() | dict(state="testing", eligible=True, availableTo=["owner"],
                                      assignedGroups=["private"], duplicate=True)
        check(verified, "available")
        for delta in [dict(availableTo=[]), dict(eligible=False), dict(assignedGroups=["default"]),
                      dict(availableTo=["owner", "other"])]:
            with self.assertRaises(Hold):
                check(verified | delta, "available")
