"""Verify Apple's iOS 27 App Attest evidence. No network, fallback CA or developer mode."""
import base64
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import re

import cbor2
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
    """Decode only definite, unambiguous DeviceCheck maps. Keep exact item boundaries."""

    def __init__(self, data):
        self.stream = BytesIO(data)
        self.decoder = cbor2.CBORDecoder(self.stream, read_size=1, max_depth=6,
                                         allow_indefinite=False, allow_duplicate_keys=False)

    def read(self):
        start = self.stream.tell()
        try:
            value = self.decoder.decode()
            # Reject extra wrappers, type aliases and semantic tags. The Apple
            # structural sample round-trips without changing map order or bytes.
            require(type(value) is dict and all(type(k) in (str, int) for k in value)
                    and cbor2.dumps(value) == self.stream.getvalue()[start:self.stream.tell()], 401)
            return value
        except Exception:
            raise Error(401) from None

    def finish(self):
        value = self.read()
        require(not self.stream.read(1), 401)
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

    def _attestation_extensions(self, values):
        # Apple's Attestation Object Validation Guide uses a byte string
        # containing a little-endian UInt32 even without the ED flag.
        fields(values, "apple_validation_category_01", "apple_bundle_version_01")
        require(values["apple_validation_category_01"] == (2).to_bytes(4, "little")
                and values["apple_bundle_version_01"] == self.policy["build"], 401)

    def _assertion_extensions(self, values):
        # This is a distinct signed format. Do not infer alternative assertion
        # encodings or flags from the attestation example.
        fields(values, "validationCategory", "bundleVersion")
        require(type(values["validationCategory"]) is int and values["validationCategory"] == 2
                and values["bundleVersion"] == self.policy["build"], 401)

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
                    and type(auth) is bytes and auth[:32] == self.rp and auth[32] in (0x40, 0xc0)
                    and auth[33:37] == bytes(4) and auth[37:53] == b"appattest" + bytes(7)
                    and auth[53:55] == b"\x00\x20", 401)
            point = self._leaf(stmt["x5c"], sha256(auth + request_hash).digest())
            require(key_id(point) == key and auth[55:87] == sha256(point).digest(), 401)
            tail = CBOR(auth[87:])
            cose = tail.read()
            require(cose == {1: 2, 3: -7, -1: 1, -2: point[1:33], -3: point[33:]}
                    and all(type(cose[k]) is int for k in (1, 3, -1)), 401)
            self._attestation_extensions(tail.finish())
            return point
        except Exception:
            raise Error(401) from None

    def assertion(self, point, encoded, request_hash):
        try:
            obj = decode(encoded)
            fields(obj, "signature", "authenticatorData")
            auth = obj["authenticatorData"]
            require(type(auth) is bytes and auth[:32] == self.rp and auth[32] == 0x80, 401)
            public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
            public.verify(obj["signature"], auth + request_hash, ec.ECDSA(hashes.SHA256()))
            self._assertion_extensions(CBOR(auth[37:]).finish())
            return int.from_bytes(auth[33:37], "big")
        except Exception:
            raise Error(401) from None
