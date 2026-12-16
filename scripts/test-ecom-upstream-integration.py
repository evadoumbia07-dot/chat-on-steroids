"""Regression tests for the source-only stable update integration."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("ecom-upstream-integration.py")
spec = importlib.util.spec_from_file_location("ecom_upstream_integration", SCRIPT)
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)

class IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.repo = Path(self.temp.name)
        self.g("init", "-q")
        self.g("config", "user.name", "Integration Test")
        self.g("config", "user.email", "test@example.invalid")
        self.write("package.json", json.dumps({"version": "2.1.60"}))
        self.write("upstream.txt", "old\n")
        self.g("add", ".")
        self.g("commit", "-qm", "official stable")
        self.stable = self.g("rev-parse", "HEAD")
        self.g("checkout", "-qb", "owner")
        for p in sync.REQUIRED:
            self.write(p, "custom retained\n")
        self.g("add", ".")
        self.g("commit", "-qm", "owner changes")
        self.base = self.g("rev-parse", "HEAD")

    def tearDown(self):
        self.temp.cleanup()

    def g(self, *args):
        return subprocess.check_output(["git", "-C", str(self.repo), *args],
            text=True, stderr=subprocess.PIPE).strip()

    def write(self, name, data):
        p = self.repo / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(data, encoding="utf-8")

    def new_release(self, conflict=False):
        self.g("checkout", "-qb", "upstream", self.stable)
        self.write("package.json", json.dumps({"version": "2.1.61"}))
        self.write("upstream.txt", "new\n")
        if conflict:
            self.write(sync.REQUIRED[0], "incompatible official change\n")
        self.g("add", ".")
        self.g("commit", "-qm", "next stable")
        stable = self.g("rev-parse", "HEAD")
        self.g("checkout", "-q", "owner")
        return stable

    def test_native_first_history_is_pinned_and_not_rewritten(self):
        with patch.object(sync, "OWNER_BASELINE", self.base):
            sync.check_owner_history(self.repo, self.base)
            with self.assertRaisesRegex(sync.SyncError, "OWNER_BASELINE_MISMATCH"):
                sync.check_owner_history(self.repo, self.stable)
            stable = self.new_release()
            with self.assertRaisesRegex(sync.SyncError, "OWNER_HISTORY_REWRITE"):
                sync.check_owner_history(self.repo, self.base, stable)
        self.assertNotEqual(sync.OWNER_TRACKING_REF, "refs/ecom/integration/owner")

    def test_current_stable_is_noop(self):
        result = sync.prepare(self.repo, self.base, self.stable, "2.1.60")
        self.assertEqual(result["status"], "UPSTREAM_ALREADY_INTEGRATED")
        self.assertFalse(result["deployment"])

    def test_new_stable_preserves_custom_history_and_dirty_worktree(self):
        stable = self.new_release()
        self.write("upstream.txt", "local uncommitted edit\n")
        result = sync.prepare(self.repo, self.base, stable, "2.1.61")
        self.assertEqual(result["status"], "CANDIDATE_PREPARED")
        self.assertTrue(result["validation_required"])
        self.assertFalse(result["deployment"])
        candidate = result["candidate"]
        self.assertEqual(self.g("show", "-s", "--format=%P", candidate), self.base + " " + stable)
        self.assertEqual(self.g("show", candidate + ":" + sync.REQUIRED[0]), "custom retained")
        self.assertEqual(self.g("show", candidate + ":upstream.txt"), "new")
        self.assertEqual(self.g("rev-parse", "HEAD"), self.base)
        self.assertEqual((self.repo / "upstream.txt").read_text(), "local uncommitted edit\n")
        self.assertEqual(sync.prepare(self.repo, self.base, stable, "2.1.61")["candidate"], candidate)

    def test_merge_conflict_does_not_create_candidate(self):
        stable = self.new_release(conflict=True)
        result = sync.prepare(self.repo, self.base, stable, "2.1.61")
        self.assertEqual(result["status"], "MERGE_CONFLICT_REVIEW_REQUIRED")
        self.assertEqual(self.g("for-each-ref", "refs/heads/ecom-upstream-candidate"), "")
        self.assertEqual(self.g("rev-parse", "HEAD"), self.base)

    def test_version_mismatch_is_rejected(self):
        with self.assertRaisesRegex(sync.SyncError, "UPSTREAM_VERSION_MISMATCH"):
            sync.prepare(self.repo, self.base, self.stable, "2.1.61")

    def test_missing_custom_files_rejected(self):
        with self.assertRaises(sync.SyncError):
            sync.prepare(self.repo, self.stable, self.stable, "2.1.60")

if __name__ == "__main__":
    unittest.main()
