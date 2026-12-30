"""Verify Apple's iOS 27 App Attest evidence. No network, fallback CA or developer mode."""
import base64
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import re

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from .protocol import Error, fields, require

# https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem
ROOT_SHA256 = "1cb9823ba28ba6ad2d33a006941de2ae4f513ef1d4e831b9f7e0fa7b6242c932"
NONCE = x509.ObjectIdentifier("1.2.840.113635.100.8.2")


def key_id(point):
    return base64.urlsafe_b64encode(sha256(point).digest()).decode().rstrip("=")


def client_hash(*parts):
    # Each input is restricted to a single ASCII line by the gateway.
    return sha256("\n".join(("photo-curator-v1", *parts)).encode("ascii")).digest()


class CBOR:
    """Small definite-length subset for DeviceCheck. Reject ambiguous keys and extra data."""

    def __init__(self, data):
        self.data = memoryview(data)
        self.offset = 0
        self.remaining = 128

    def take(self, count):
        end = self.offset + count
        require(end <= len(self.data), 401)
        part = self.data[self.offset:end]
        self.offset = end
        return bytes(part)

    def read(self, depth=0):
        self.remaining -= 1
        require(depth <= 6 and self.remaining >= 0, 401)
        kind, length = divmod(self.take(1)[0], 32)
        require(kind <= 5 and length <= 27, 401)
        if length >= 24:
            length = int.from_bytes(self.take(1 << (length - 24)), "big")
        if kind <= 1:
            return length if kind == 0 else -1 - length
        if kind <= 3:
            data = self.take(length)
            return data if kind == 2 else data.decode("utf-8")
        require(length <= 32, 401)
        if kind == 4:
            return [self.read(depth + 1) for _ in range(length)]
        result = {}
        for _ in range(length):
            key = self.read(depth + 1)
            require(type(key) in (str, int) and key not in result, 401)
            result[key] = self.read(depth + 1)
        return result

    def finish(self):
        value = self.read()
        require(self.offset == len(self.data) and type(value) is dict, 401)
        return value


def decode(encoded):
    require(type(encoded) is str and 0 < len(encoded) <= 32768, 401)
    return CBOR(base64.b64decode(encoded, validate=True)).finish()


class AppAttest:
    def __init__(self, policy):
        fields(policy, "appID", "build", "internalDistributionSHA256")
        require(re.fullmatch(r"[A-Z0-9]{10}\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", policy["appID"])
                and re.fullmatch(r"[0-9]+(?:\.[0-9]+){0,2}", policy["build"])
                and re.fullmatch(r"[0-9a-f]{64}", policy["internalDistributionSHA256"]), 503)
        self.policy = dict(policy)
        self.rp = sha256(policy["appID"].encode("ascii")).digest()
        self.root = x509.load_pem_x509_certificate(Path(__file__).with_name("apple_app_attest.pem").read_bytes())
        require(self.root.fingerprint(hashes.SHA256()).hex() == ROOT_SHA256, 503)

    def _extensions(self, values):
        # Apple's validation guide names the assertion fields in camelCase.
        # Reject incomplete or conflicting pairs, including mixed spellings.
        for category, version in (("apple_validation_category_01", "apple_bundle_version_01"),
                                  ("validationCategory", "bundleVersion")):
            if category in values or version in values:
                require(values.get(category) == 2 and values.get(version) == self.policy["build"], 401)
        require("apple_validation_category_01" in values or "validationCategory" in values, 401)

    def _leaf(self, chain, nonce):
        require(type(chain) is list and len(chain) == 2 and all(type(c) is bytes for c in chain), 401)
        leaf, intermediate = map(x509.load_der_x509_certificate, chain)
        now = datetime.now(timezone.utc)
        for cert in (leaf, intermediate, self.root):
            require(cert.not_valid_before_utc <= now <= cert.not_valid_after_utc
                    and all(not ext.critical or isinstance(ext.value, (x509.BasicConstraints, x509.KeyUsage))
                            for ext in cert.extensions), 401)
            usage = cert.extensions.get_extension_for_class(x509.KeyUsage).value
            if cert is leaf:
                require(usage.digital_signature and not usage.key_cert_sign, 401)
                try:
                    require(not cert.extensions.get_extension_for_class(x509.BasicConstraints).value.ca, 401)
                except x509.ExtensionNotFound:
                    pass
            else:
                ca = cert.extensions.get_extension_for_class(x509.BasicConstraints).value
                require(ca.ca and usage.key_cert_sign and
                        (cert is intermediate or ca.path_length is None or ca.path_length >= 1), 401)
        for cert, issuer in ((leaf, intermediate), (intermediate, self.root)):
            require(isinstance(cert.signature_hash_algorithm, (hashes.SHA256, hashes.SHA384, hashes.SHA512)), 401)
            cert.verify_directly_issued_by(issuer)
        extension = leaf.extensions.get_extension_for_oid(NONCE).value
        require(extension.value == b"\x30\x24\xa1\x22\x04\x20" + nonce, 401)
        public = leaf.public_key()
        require(isinstance(public, ec.EllipticCurvePublicKey) and isinstance(public.curve, ec.SECP256R1), 401)
        return public.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)

    def attest(self, key, encoded, request_hash):
        try:
            obj = decode(encoded)
            fields(obj, "fmt", "attStmt", "authData")
            stmt, auth = obj["attStmt"], obj["authData"]
            fields(stmt, "x5c", "receipt")
            require(obj["fmt"] == "apple-appattest" and type(stmt["receipt"]) is bytes and stmt["receipt"]
                    and type(auth) is bytes and auth[:32] == self.rp and auth[32] & 0xc0 == 0xc0
                    and auth[33:37] == bytes(4) and auth[37:53] == b"appattest" + bytes(7)
                    and auth[53:55] == b"\x00\x20", 401)
            point = self._leaf(stmt["x5c"], sha256(auth + request_hash).digest())
            require(key_id(point) == key and auth[55:87] == sha256(point).digest(), 401)
            tail = CBOR(auth[87:])
            require(tail.read() == {1: 2, 3: -7, -1: 1, -2: point[1:33], -3: point[33:]}, 401)
            self._extensions(tail.finish())
            return point
        except Exception:
            raise Error(401) from None

    def assertion(self, point, encoded, request_hash):
        try:
            obj = decode(encoded)
            fields(obj, "signature", "authenticatorData")
            auth = obj["authenticatorData"]
            require(type(auth) is bytes and auth[:32] == self.rp and auth[32] & 0xc0 == 0x80, 401)
            public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
            public.verify(obj["signature"], auth + request_hash, ec.ECDSA(hashes.SHA256()))
            self._extensions(CBOR(auth[37:]).finish())
            return int.from_bytes(auth[33:37], "big")
        except Exception:
            raise Error(401) from None
