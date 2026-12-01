"""Host-side gate for the existing ECOM VPS CoS upgrade procedure.

No service calls, privilege escalation, scheduler or worker. The trusted
existing upgrader must acquire its own maintenance admission and verify
the systemd drop-in before using this module. Only the host administrator
can open the production gate. It deliberately persists across a crash.
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import stat
import tempfile
from pathlib import Path

PRODUCTION_ROOT = Path("/var/lib/ecom-os-vps/cos-update-backups")
TRANSACTION = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{7,95}\Z")
SHA256 = re.compile(r"[0-9a-f]{64}\Z")
UNIT = "ecom-vps-cos-graphical.service"


def _sync_dir(path: Path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _write(path: Path, data: bytes):
    fd, temp = tempfile.mkstemp(prefix=".maintenance-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp, path)
        _sync_dir(path.parent)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def _private_dir(path: Path, owner_uid: int):
    s = path.lstat()
    if not stat.S_ISDIR(s.st_mode) or s.st_uid != owner_uid or s.st_mode & 0o022:
        raise RuntimeError("UNSAFE_MAINTENANCE_DIRECTORY")


class MaintenanceGate:
    """One persistent launch fence. No expiry and no automatic clear on error.

    Methods are invoked ONLY by the existing privileged maintenance adapter,
    after its independently verified admission, backup and package readback.
    The receipt arguments are binding metadata, not proof by themselves.
    """
    def __init__(self, root=PRODUCTION_ROOT, *, fixture=False):
        self.root = Path(root)
        self.owner = os.geteuid()
        if not fixture and (self.owner != 0 or self.root != PRODUCTION_ROOT):
            raise PermissionError("HOST_ADMIN_REQUIRED")
        self.fixture = fixture
        self.active = self.root / "maintenance.active"
        self.inhibit = self.active / "inhibit-start"
        self.record = self.active / "receipt.json"
        self.fd = None

    def __enter__(self):
        _private_dir(self.root, self.owner)
        self.fd = os.open(self.root / ".cos-maintenance.lock",
                          os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            s = os.fstat(self.fd)
            if not stat.S_ISREG(s.st_mode) or s.st_uid != self.owner or s.st_mode & 0o077:
                raise RuntimeError("UNSAFE_MAINTENANCE_LOCK")
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return self
        except BaseException:
            os.close(self.fd)
            self.fd = None
            raise

    def __exit__(self, *exc):
        # Release only the mutex. Never silently remove the durable fence.
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None

    def _locked(self):
        if self.fd is None:
            raise RuntimeError("MAINTENANCE_LOCK_REQUIRED")

    def _read(self, txn):
        self._locked()
        _private_dir(self.active, self.owner)
        s = self.record.lstat()
        if not stat.S_ISREG(s.st_mode) or s.st_uid != self.owner or s.st_mode & 0o077 or s.st_size > 8192:
            raise RuntimeError("UNSAFE_MAINTENANCE_RECEIPT")
        value = json.loads(self.record.read_text())
        if value.get("transaction") != txn or value.get("unit") != UNIT:
            raise RuntimeError("MAINTENANCE_OWNER_MISMATCH")
        return value

    def _save(self, value):
        _write(self.record, (json.dumps(value, sort_keys=True) + "\n").encode())

    def begin(self, txn, candidate_sha, rollback_sha):
        self._locked()
        if not TRANSACTION.fullmatch(txn) or not SHA256.fullmatch(candidate_sha) or not SHA256.fullmatch(rollback_sha) or candidate_sha == rollback_sha:
            raise ValueError("MAINTENANCE_ID_OR_DIGEST_INVALID")
        # Never overwrite a surviving transaction. A crash is a recovery
        # incident, not permission to start a new one.
        if self.active.exists() or self.active.is_symlink():
            raise FileExistsError("MAINTENANCE_ALREADY_ACTIVE")
        pending = Path(tempfile.mkdtemp(prefix=".maintenance-stage-", dir=self.root))
        value = {"transaction": txn, "unit": UNIT, "phase": "INHIBITED",
                 "candidate_sha256": candidate_sha, "rollback_sha256": rollback_sha}
        _write(pending / "inhibit-start", b"hold\n")
        _write(pending / "receipt.json", (json.dumps(value, sort_keys=True) + "\n").encode())
        # Publish the full fence atomically before any stop or backup.
        pending.rename(self.active)
        _sync_dir(self.root)
        return value

    def allow_boot(self, txn, *, installed_sha, backup_sha, readback):
        value = self._read(txn)
        expected = value["candidate_sha256"] if value["phase"] == "INHIBITED" else value["rollback_sha256"]
        if value["phase"] not in ("INHIBITED", "ROLLBACK_INHIBITED") or not self.inhibit.is_file():
            raise RuntimeError("MAINTENANCE_PHASE_INVALID")
        if installed_sha != expected or not SHA256.fullmatch(backup_sha):
            raise RuntimeError("PACKAGE_OR_BACKUP_MISMATCH")
        if value.get("backup_sha256", backup_sha) != backup_sha:
            raise RuntimeError("BACKUP_IDENTITY_CHANGED")
        # readback is a trusted host callback. It must attest actual offline
        # service/profile, archive comparison and the exact installed payload.
        # Merely passing a model-generated receipt is not sufficient.
        if readback(installed_sha, backup_sha) is not True:
            raise RuntimeError("MAINTENANCE_DISK_READBACK_UNVERIFIED")
        value["backup_sha256"] = backup_sha
        value["phase"] = "CANDIDATE_BOOT" if value["phase"] == "INHIBITED" else "ROLLBACK_BOOT"
        value["boot_sha256"] = installed_sha
        self._save(value)
        # Only after the verified disk transition may a start be attempted.
        self.inhibit.unlink()
        _sync_dir(self.active)
        return value

    def inhibit_rollback(self, txn):
        value = self._read(txn)
        if value["phase"] != "CANDIDATE_BOOT":
            raise RuntimeError("MAINTENANCE_PHASE_INVALID")
        _write(self.inhibit, b"hold\n")
        value["phase"] = "ROLLBACK_INHIBITED"
        self._save(value)
        return value

    def finish(self, txn, *, verify_runtime):
        value = self._read(txn)
        if value["phase"] not in ("CANDIDATE_BOOT", "ROLLBACK_BOOT") or self.inhibit.exists():
            raise RuntimeError("MAINTENANCE_PHASE_INVALID")
        if verify_runtime(value["boot_sha256"]) is not True:
            raise RuntimeError("MAINTENANCE_RUNTIME_UNVERIFIED")
        value["phase"] = "VERIFIED"
        self._save(value)
        # Archive the receipt, do not erase it. No restart is performed here.
        dest = self.root / ("maintenance.receipt." + txn)
        if dest.exists() or dest.is_symlink():
            raise RuntimeError("MAINTENANCE_RECEIPT_EXISTS")
        self.active.rename(dest)
        _sync_dir(self.root)
        return value
