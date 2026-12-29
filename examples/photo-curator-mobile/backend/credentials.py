"""Single-tenant, opt-in encrypted credential vault. Keys never enter request results."""
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import threading

from cryptography.fernet import Fernet

from .protocol import require


def read_private_file(path, limit=8192):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or info.st_mode & 0o077 or info.st_size > limit):
            raise ValueError("Private credential file required")
        return stream.read(limit + 1)


def valid_key(key):
    return type(key) is str and re.fullmatch(r"sk-[A-Za-z0-9_-]{8,512}", key) is not None


class CredentialManager:
    """One instance per private worker; callers serialize mutations with Ledger.lock."""

    def __init__(self, state, vault_key, *, default_funding, operator_key=None, reviewer=None, allow_byok=True):
        self.state = Path(state).absolute()
        self.state.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = self.state.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077
                or default_funding not in ("trial", "owner")):
            raise ValueError("Private credential state required")
        self.path = self.state / "credentials.vault"
        self.cipher = Fernet(vault_key)
        if type(allow_byok) is not bool or (not allow_byok and default_funding != "trial"):
            raise ValueError("Invalid credential policy")
        self.allow_byok = allow_byok
        self.default_funding = default_funding
        self.operator_key = operator_key
        self.lock = threading.RLock()
        self.epoch = 0
        if reviewer is None:
            from .reviewer import review_with_key
            reviewer = review_with_key
        self.reviewer = reviewer
        self.reload()

    def reload(self):
        """Service repeats this only after acquiring the exclusive private-state lock."""
        with self.lock:
            self.funding, self.user_key = "disabled", None
            self.retire_legacy = False
            self.epoch += 1
            self._reload()

    def _reload(self):
        default_funding, operator_key = self.default_funding, self.operator_key
        try:
            record = json.loads(self.cipher.decrypt(read_private_file(self.path)).decode())
            if (record.keys() != {"default", "funding", "key"}
                    or record["default"] != default_funding
                    or record["funding"] not in (default_funding, "disabled", "byok")
                    or (not valid_key(record["key"]) if record["funding"] == "byok"
                        else record["key"] is not None)):
                raise ValueError("Invalid credential vault")
            if not self.allow_byok and record["funding"] == "byok":
                # Never return the prior personal key or switch who pays. Write the
                # disabled tombstone only after the service acquires exclusive state.
                self.retire_legacy = True
                return
            self.funding, self.user_key = record["funding"], record["key"]
        except FileNotFoundError:
            self.funding, self.user_key = (default_funding if operator_key else "disabled"), None

    def _key(self):
        if self.funding == "byok" and self.allow_byok:
            return self.user_key
        if self.funding == self.default_funding and self.operator_key is not None:
            try:
                key = self.operator_key()
            except Exception:
                return None
            return key if valid_key(key) else None
        return None

    def status(self):
        with self.lock:
            return dict(funding=self.funding, ready=self._key() is not None,
                        supportsBYOK=self.allow_byok, provider="OpenAI")

    def _store(self, funding, key):
        # Persist disabled state too; neither a restart nor a missing user key
        # silently re-enables operator funding.
        self.funding, self.user_key = "disabled", None
        self.epoch += 1
        data = self.cipher.encrypt(json.dumps(
            dict(default=self.default_funding, funding=funding, key=key),
            separators=(",", ":")).encode())
        fd, temp = tempfile.mkstemp(prefix=".credentials-", dir=self.state)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temp, self.path)
            directory = os.open(self.state, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            Path(temp).unlink(missing_ok=True)
        self.funding, self.user_key = funding, key

    def initialize(self):
        """Persist initial funding only while the worker owns its state lock."""
        with self.lock:
            if self.retire_legacy or not self.path.exists():
                self._store(self.funding, self.user_key)
                self.retire_legacy = False

    def set_key(self, key):
        require(self.allow_byok, 403)
        require(valid_key(key))
        with self.lock:
            self._store("byok", key)
            return self.status()

    def revoke(self):
        with self.lock:
            self._store("disabled", None)
            return self.status()

    def restore(self, funding):
        with self.lock:
            require(self.allow_byok, 403)
            require(funding == self.default_funding and self.operator_key is not None, 409)
            try:
                key = self.operator_key()
            except Exception:
                key = None
            require(valid_key(key), 409)
            self._store(funding, None)
            return self.status()

    def review(self, *, guard=nullcontext, **params):
        with self.lock:
            key, epoch = self._key(), self.epoch
            require(key is not None, 403)

        @contextmanager
        def permission():
            # Consistent order: ledger lock then credential lock, held only
            # across the actual HTTP upload, not SDK setup or inference.
            with guard(), self.lock:
                require(epoch == self.epoch and key == self._key(), 409)
                yield

        return self.reviewer(key, **params, guard=permission)
