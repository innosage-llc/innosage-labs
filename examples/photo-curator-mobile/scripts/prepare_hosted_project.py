"""Prepare private, role-specific files for one explicitly approved tester project.

Offline only. The operator supplies paths, never a key in argv or the environment.
Provisioning these files does not run the server, enroll devices or enable egress.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import sys
import time

from cryptography.fernet import Fernet

from backend.app_attest import AppAttest
from backend.credentials import valid_key
from backend.hosted import SLOTS, validate_project
from backend.hosted_worker import bootstrap_digest, secret_file
from backend.storage import Sponsored


def prepare(roles, key_file, destination, *, project_cents, not_before, expires_at, device_policy=None):
    project = dict(policy=Sponsored.consent, authorization=secrets.token_hex(32),
                   appAttest=device_policy, projectCents=project_cents, notBefore=not_before, expiresAt=expires_at)
    validate_project(project)
    key = secret_file(key_file).decode("ascii").strip()
    if not valid_key(key) or not key.startswith("sk-proj-"):
        raise ValueError("Dedicated project key reference required")
    envelopes = {}
    bindings, vaults = set(), set()
    for slot in SLOTS:
        role = roles / ("worker-" + slot)
        binding = bootstrap_digest(role / "bootstrap")
        vault = secret_file(role / "vault").strip()
        if binding in bindings or vault in vaults:
            raise ValueError("Distinct worker inputs required")
        bindings.add(binding)
        vaults.add(vault)
        lease = dict(policy=project["policy"], authorization=project["authorization"],
                     notBefore=not_before, expiresAt=expires_at, slot=slot,
                     workerBinding=binding, projectKey=key)
        envelopes[slot] = Fernet(vault).encrypt(json.dumps(lease).encode())
    if device_policy is None:
        raise ValueError("Missing approved internal distribution and device policy")
    AppAttest(device_policy)
    destination.mkdir(mode=0o700)
    for slot, envelope in envelopes.items():
        folder = destination / ("worker-" + slot)
        folder.mkdir(mode=0o700)
        (folder / "trial").write_bytes(envelope)
        (folder / "trial").chmod(0o400)
    # Write the non-secret gateway authority last. A partial set cannot start.
    gateway = destination / "gateway"
    gateway.mkdir(mode=0o700)
    (gateway / "project").write_text(json.dumps(project, sort_keys=True))
    (gateway / "project").chmod(0o400)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("roles", "key-file", "destination"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--device-policy", type=Path, required=True)
    parser.add_argument("--project-cents", type=int, required=True)
    parser.add_argument("--expires-at", type=int, required=True)
    try:
        options = vars(parser.parse_args())
        options["device_policy"] = json.loads(secret_file(options["device_policy"]))
        prepare(**options, not_before=int(time.time()))
    except Exception:
        sys.exit("Project setup held. Check the private references, authority and fresh destination.")
