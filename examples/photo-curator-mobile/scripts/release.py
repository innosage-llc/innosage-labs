"""Offline evidence checks. This command cannot register, sign or upload anything."""
import argparse
from datetime import date, datetime, timezone
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile
import zipfile

from PIL import Image

from scripts import hosted_release


from scripts.first_build import Hold, first_build_audience, instant, require, verify_approval, verify_upload_record


def _identity(values, listing=False):
    patterns = {
        "team": "[A-Z0-9]{10}", "bundle": r"(?:[A-Za-z0-9-]+\.){2,}[A-Za-z0-9-]+",
        "locale": "[a-z]{2}-[A-Z]{2}", "sku": "[A-Za-z0-9][A-Za-z0-9_.-]{0,99}",
        "version": r"0\.1(?:\.0)?", "build": "[1-9][0-9]{0,3}", "app": "[1-9][0-9]*",
        "revision": "[a-f0-9]{40}", "artwork": "[a-f0-9]{64}",
        "cloudDistributionCert": "[a-f0-9]{64}",
    }
    if listing:
        patterns = {k: patterns[k] for k in ("team", "bundle", "locale", "sku")}
    for field, pattern in patterns.items():
        require(type(values[field]) is str and re.fullmatch(pattern, values[field]), field)
    for field in (("name", "display") if listing else ("name", "display", "tester", "group")):
        s = values[field]
        require(type(s) is str and s.isprintable() and s.strip() == s
                and 0 < len(s) <= (30 if field in ("name", "display") else 128), field)


def check(proof, phase, history=(), *, now=None):
    """Manual evidence must come from the current team, source and Apple UI."""
    try:
        require(phase in ("preflight", "upload", "assignment", "available"), "phase")
        if phase == "preflight":
            require(not history, "unexpected historical release")
            proposal = proof["proposal"]
            _identity(proposal, listing=True)
            require(proof["access"] is True and proof["team"] == proposal["team"], "team access")
            require(proof["nameConflict"] is False and proof["conflict"] is False
                    and proof["skuConflict"] is False, "listing conflict")
            require(proof["agreementsClear"] is True, "agreement")
            return
        expected = proof["approved"]
        _identity(expected)
        require(expected == proof["observed"], "identity mismatch")
        for field in ("access", "restricted", "identityApproved", "artworkApproved",
                      "signed", "exportCleared", "agreementsClear", "mainVerified",
                      "reviewed", "checks", "backend"):
            require(proof[field] is True, field)
        for field in ("conflict", "nameConflict", "publicLink"):
            require(proof[field] is False, field)
        require(date.fromisoformat(proof["expires"]) > datetime.now(timezone.utc).date(), "expiration")
        require(proof["distribution"] == "app-store-connect", "method")
        if "hostedOrigin" in expected:
            hosted_release.fields(proof, now)
        if "testerAccounts" in expected:
            first_build_audience(proof, phase, history, now)
            return
        require(not history and phase != "assignment" and
                not ({"stage", "inventory", "processedBuild", "uploadRecordSHA256"} & proof.keys()),
                "missing first-build authorization")
        group, owner = expected["group"], expected["tester"]
        require(proof["individual"] == [] and type(proof["groups"]) is list, "tester inventory")
        seen = set()
        for item in proof["groups"]:
            key = item["id"]
            require(type(key) is str and key and key not in seen and item["internal"] is True, "group scope")
            seen.add(key)
            require(type(item["automatic"]) is bool and type(item["members"]) is list, "group settings")
            if key == group:
                require(not item["automatic"] and item["members"] == [owner], "owner group")
            else:
                # Include the built-in App Store Connect Users group even if it is empty.
                require(not item["members"], "inherited access")
        require(group in seen and proof["defaultGroup"] in seen and proof["defaultGroup"] != group,
                "missing default group inventory")
        if phase == "upload":
            require(proof["state"] == "ready" and proof["duplicate"] is False, "build already used")
        else:
            require(proof["state"] == "testing" and proof["eligible"] is True
                    and proof["availableTo"] == [owner] and proof["assignedGroups"] == [group]
                    and proof["duplicate"] is True, "processing or audience")
    except (TypeError, KeyError, ValueError, AttributeError):
        raise Hold("incomplete evidence") from None


def run(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL)


def _catalog_icon(directory):
    rows = json.loads(run("xcrun", "assetutil", "--info", directory / "Assets.car"))
    icons = [row for row in rows if row.get("AssetType") == "Icon Image"]
    require(len(icons) == 1 and icons[0].get("Name") == "AppIcon", "primary icon")
    icon = icons[0]
    require(icon["PixelWidth"] == icon["PixelHeight"] == 1024 and icon["Scale"] == 1
            and icon["RenditionName"] == "AppIcon.png"
            and re.fullmatch(r"[a-fA-F0-9]{64}", icon["SHA1Digest"]), "catalog rendition")
    return icon["SHA1Digest"]


def verify_icons(app, info, approved):
    # Independently compile the exact approved bytes. A signed bundle, a lone
    # PNG digest and a matching asset name cannot bind the rendered artwork.
    require(re.fullmatch(r"[0-9]+(?:[.][0-9]+){0,2}", info["MinimumOSVersion"]), "iOS version")
    with tempfile.TemporaryDirectory(dir=os.getenv("BUILD_SCRATCH_DIR")) as tmp:
        root = Path(tmp)
        assets = root / "Assets.xcassets"
        source = assets / "AppIcon.appiconset"
        source.mkdir(parents=True)
        metadata = dict(info=dict(author="xcode", version=1))
        (assets / "Contents.json").write_text(json.dumps(metadata))
        entry = dict(filename="AppIcon.png", idiom="universal", platform="ios", size="1024x1024")
        (source / "Contents.json").write_text(json.dumps(dict(metadata, images=[entry])))
        (source / "AppIcon.png").write_bytes(approved)
        reference, partial = root / "reference", root / "partial.plist"
        reference.mkdir()
        run("xcrun", "actool", assets, "--compile", reference, "--platform", "iphoneos",
            "--target-device", "iphone", "--minimum-deployment-target", info["MinimumOSVersion"],
            "--output-partial-info-plist", partial, "--app-icon", "AppIcon", "--compress-pngs")
        primary = plistlib.loads(partial.read_bytes())["CFBundleIcons"]
        require(info["CFBundleIcons"] == primary and primary["CFBundlePrimaryIcon"]["CFBundleIconName"]
                == "AppIcon" and "CFBundleAlternateIcons" not in primary, "icon declaration")
        require(_catalog_icon(reference) == _catalog_icon(app), "compiled artwork")
        expected = {p.name: p.read_bytes() for p in reference.glob("AppIcon*.png")}
        actual = {p.name: p.read_bytes() for p in app.glob("AppIcon*.png")}
        require(expected and expected == actual and all(
            any(name.startswith(stem + "@") for name in expected)
            for stem in primary["CFBundlePrimaryIcon"]["CFBundleIconFiles"]), "device icons")


def verify_export(options, team, ipa, app, expected_digest, *, internal=False):
    """Check the exact local IPA and the app extracted from it, without uploading or signing."""
    wanted = {"method": "app-store-connect", "destination": "export", "teamID": team,
              "signingStyle": "automatic", "manageAppVersionAndBuildNumber": False,
              "testFlightInternalTestingOnly": internal, "uploadSymbols": True}
    require(all(type(options.get(k)) is type(v) and options[k] == v for k, v in wanted.items())
            and not ({"signingCertificate", "provisioningProfiles"} & options.keys()), "export options")
    require(not app.is_symlink() and app.is_dir() and app.suffix == ".app"
            and not ipa.is_symlink() and ipa.is_file(), "export files")
    with ipa.open("rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == expected_digest, "IPA digest")
        stream.seek(0)
        with zipfile.ZipFile(stream) as archive:
            contents = {}
            for member in archive.infolist():
                path = member.filename
                if not path.startswith("Payload/") or member.is_dir():
                    continue
                prefix = "Payload/" + app.name + "/"
                require(path.startswith(prefix) and path not in contents, "IPA payload")
                contents[path] = member
            local = {}
            for path in app.rglob("*"):
                require(not path.is_symlink(), "unexpected app symlink")
                if path.is_file():
                    local["Payload/" + app.name + "/" + path.relative_to(app).as_posix()] = path
            require(local and contents.keys() == local.keys(), "IPA app inventory")
            for key, path in local.items():
                with archive.open(contents[key]) as saved, path.open("rb") as observed:
                    require(contents[key].file_size == path.stat().st_size and
                            hashlib.file_digest(saved, "sha256").digest() ==
                            hashlib.file_digest(observed, "sha256").digest(), "IPA app bytes")


def public_signer_digest(app):
    """Extract only the public DER signing certificate from the signed payload."""
    with tempfile.TemporaryDirectory(dir=os.getenv("BUILD_SCRATCH_DIR")) as tmp:
        # codesign's prefix is an OPTIONAL argument; attach it using "=" or it
        # interprets the separate prefix as another executable to inspect.
        prefix = Path(tmp) / "signer"
        run("codesign", "-d", "--extract-certificates=" + str(prefix), app)
        return hashlib.sha256(Path(str(prefix) + "0").read_bytes()).hexdigest()


def inspect_app(app, values, artwork):
    """Check actual distribution product, including embedded profile and effective entitlements."""
    run("codesign", "--verify", "--strict", "--deep", app)
    require(public_signer_digest(app) == values["cloudDistributionCert"],
            "approved existing cloud distribution certificate")
    info = plistlib.loads((app / "Info.plist").read_bytes())
    hosted_release.app_origin(info, values)
    signed = plistlib.loads(run("codesign", "-d", "--entitlements", ":-", app))
    profile = plistlib.loads(run("security", "cms", "-D", "-i", app / "embedded.mobileprovision"))
    team, identifier = values["team"], values["bundle"]
    require(profile["ExpirationDate"] > datetime.now(timezone.utc).replace(tzinfo=None)
            and profile["TeamIdentifier"] == [team] and not profile.get("ProvisionedDevices")
            and not profile.get("ProvisionsAllDevices"), "distribution profile")
    allowed = {"application-identifier", "com.apple.developer.team-identifier",
               "keychain-access-groups", "beta-reports-active", "get-task-allow"}
    if "hostedOrigin" in values:
        entitlement = "com.apple.developer.devicecheck.appattest-environment"
        allowed.add(entitlement)
        require(signed.get(entitlement) == "production"
                and profile["Entitlements"].get(entitlement) == "production", "production App Attest")
    require(set(signed) <= allowed, "unexpected capability")
    for source in (signed, profile["Entitlements"]):
        require(source["application-identifier"] == team + "." + identifier
                and source["com.apple.developer.team-identifier"] == team
                and source.get("get-task-allow", False) is False
                and source.get("beta-reports-active") is True, "signing scope")
    require(set(signed.get("keychain-access-groups", [])) <= {team + "." + identifier}, "keychain scope")
    for key, field in [("CFBundleIdentifier", "bundle"), ("CFBundleDisplayName", "display"),
                       ("CFBundleShortVersionString", "version"), ("CFBundleVersion", "build")]:
        require(info[key] == values[field], field)
    require(info["UIDeviceFamily"] == [1] and info["CFBundleSupportedPlatforms"] == ["iPhoneOS"]
            and not info.get("NSAppTransportSecurity") and not (app / "PlugIns").exists(), "target")
    for key in ("NSPhotoLibraryUsageDescription", "NSCameraUsageDescription", "NSLocalNetworkUsageDescription"):
        require(info[key].strip(), key)
    privacy = plistlib.loads((app / "PrivacyInfo.xcprivacy").read_bytes())
    require(privacy["NSPrivacyTracking"] is False and not privacy["NSPrivacyTrackingDomains"]
            and len(privacy["NSPrivacyCollectedDataTypes"]) >= 3, "privacy manifest")
    binary = (app / info["CFBundleExecutable"]).read_bytes()
    require(not any(x in binary for x in (b"-weekend-fixture", b"-hosted-review-fixture", b"simulator-signing-fixture",
                                           b"attestation-failure-once", b"/v3/invite/claim", b"Use simulator code", b"OPENAI_API_KEY",
                                           b"BEGIN PRIVATE KEY", b"sk-proj-")), "release isolation")
    require(not any(p.suffix.lower() in (".pem", ".p8", ".p12", ".env", ".sqlite", ".key")
                    or p.name in ("pair.json", ".env", "service.json") for p in app.rglob("*")), "resources")
    approved = artwork.read_bytes()
    require(hashlib.sha256(approved).hexdigest() == values["artwork"], "artwork digest")
    with Image.open(BytesIO(approved)) as source:
        require(source.format == "PNG" and source.size == (1024, 1024)
                and source.mode == "RGB" and "transparency" not in source.info, "opaque artwork")
        source.verify()
    verify_icons(app, info, approved)


def private_bytes(path):
    require(path is not None and not path.is_symlink() and path.is_file()
            and path.stat().st_mode & 0o077 == 0, "private evidence")
    return path.read_bytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("preflight", "upload", "assignment", "available"))
    parser.add_argument("--proof", type=Path, required=True)
    parser.add_argument("--app", type=Path)
    parser.add_argument("--ipa", type=Path)
    parser.add_argument("--export-options", type=Path)
    parser.add_argument("--artwork", type=Path)
    parser.add_argument("--audience-approval", type=Path)
    parser.add_argument("--upload-receipt", type=Path)
    parser.add_argument("--upload-record", type=Path)
    parser.add_argument("--prior-proof", action="append", type=Path, default=[])
    for hosted in ("deployment", "inventory", "live-proof", "current-inventory",
                   "synthetic-approval", "synthetic-deployment", "synthetic-inventory", "synthetic-readback"):
        parser.add_argument("--hosted-" + hosted, type=Path)
    parser.add_argument("--prior-hosted-current-inventory", action="append", type=Path, default=[])
    args = parser.parse_args()
    try:
        proof = json.loads(private_bytes(args.proof))
        require(len(args.prior_proof) <= 2 and len(args.prior_hosted_current_inventory) == len(args.prior_proof),
                "unexpected or missing prior hosted proof files")
        if args.phase != "preflight":
            require("hostedOrigin" in proof["approved"], "hosted-first trial evidence required")
        if args.phase != "preflight" and "testerAccounts" in proof["approved"]:
            approval = private_bytes(args.audience_approval)
            require(hashlib.sha256(approval).hexdigest() == proof["approved"]["audienceApprovalSHA256"],
                    "original private audience approval")
            verify_approval(json.loads(approval), proof["approved"])
            if args.phase == "upload":
                require(args.upload_receipt is None and args.upload_record is None, "unexpected upload receipt")
        else:
            require(args.audience_approval is None and args.upload_receipt is None and args.upload_record is None,
                    "unexpected evidence")
        history, hashes = [], []
        for path in args.prior_proof:
            data = private_bytes(path)
            prior = json.loads(data)
            require(prior.get("priorProofSHA256", []) == hashes, "prior proof chain")
            history.append(prior)
            hashes.append(hashlib.sha256(data).hexdigest())
        require(proof.get("priorProofSHA256", []) == hashes, "proof chain")
        # Historical phases must pass their own full release checks at the time observed.
        for i, prior in enumerate(history):
            now = max(instant(prior["inventory"]["observedAt"]), instant(prior["hostedObservedAt"]))
            check(prior, ("upload", "assignment")[i], history[:i], now=now)
        check(proof, args.phase, history)
        hosted_paths = (args.hosted_deployment, args.hosted_inventory, args.hosted_live_proof,
                        args.hosted_current_inventory, args.hosted_synthetic_approval,
                        args.hosted_synthetic_deployment, args.hosted_synthetic_inventory,
                        args.hosted_synthetic_readback)
        if args.phase != "preflight":
            current = [private_bytes(path) for path in hosted_paths]
            for i, (prior, prior_inventory_file) in enumerate(zip(history, args.prior_hosted_current_inventory)):
                observed = max(instant(prior["inventory"]["observedAt"]), instant(prior["hostedObservedAt"]))
                hosted_release.verify(prior, ("upload", "assignment")[i], *current[:3],
                                      private_bytes(prior_inventory_file), *current[4:], now=observed)
            require(all(instant(a["hostedObservedAt"]) < instant(b["hostedObservedAt"])
                        for a,b in zip(history,[*history[1:],proof])), "new hosted inventory required after each stage")
            hosted_release.verify(proof, args.phase, *current)
        else:
            require(not any(hosted_paths), "unexpected hosted release evidence")
        if history:
            receipt, record = private_bytes(args.upload_receipt), private_bytes(args.upload_record)
            require(receipt.strip() and hashlib.sha256(record).hexdigest() == proof["uploadRecordSHA256"],
                    "nonempty private Apple receipt and original upload record")
            upload_record = json.loads(record)
            verify_upload_record(upload_record, proof, history, hashlib.sha256(receipt).hexdigest())
            hosted_release.action_timing(upload_record, proof, history)
        if args.phase == "preflight":
            print("Read-only inventory consistent. No approval, registration or global availability implied.")
            return
        require(args.app and args.ipa and args.export_options and args.artwork, "local Apple export and approved artwork")
        verify_export(plistlib.loads(args.export_options.read_bytes()), proof["approved"]["team"],
                      args.ipa, args.app, proof["ipaSHA256"], internal="hostedOrigin" in proof["approved"])
        inspect_app(args.app, proof["approved"], args.artwork)
        print("Offline checks passed. Verify current Apple access and group membership in person.")
    except Hold as error:
        sys.exit(f"Hold release. Check {error}.")
    except (OSError, ValueError, KeyError, AttributeError, TypeError, subprocess.SubprocessError,
            plistlib.InvalidFileException, zipfile.BadZipFile, RuntimeError):
        sys.exit("Hold release. Could not verify inventory or signed product.")


if __name__ == "__main__":
    main()
