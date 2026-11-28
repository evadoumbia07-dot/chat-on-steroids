import importlib.util
import pathlib
import tempfile
import unittest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / "scripts/ecom-cos-maintenance-gate.py"
spec = importlib.util.spec_from_file_location("gate", SOURCE)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
A, B, C = "a"*64, "b"*64, "c"*64
TX = "maintenance-20261128"

class GateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.g = gate.MaintenanceGate(self.root, fixture=True)

    def tearDown(self):
        self.tmp.cleanup()

    def test_mutex_and_durable_fence(self):
        with self.g as g:
            g.begin(TX, A, B)
            self.assertTrue(g.inhibit.exists())
            with self.assertRaises(BlockingIOError):
                with gate.MaintenanceGate(self.root, fixture=True): pass
        self.assertTrue(self.g.inhibit.exists())
        with self.g as g:
            with self.assertRaises(FileExistsError): g.begin("other-txn", A, B)
            with self.assertRaises(RuntimeError): g.allow_boot("other-txn", installed_sha=A, backup_sha=C, readback=lambda *_: True)

    def test_wrong_package_or_failed_readback_stays_inhibited(self):
        with self.g as g:
            g.begin(TX, A, B)
            for sha, proof in [(B, True), (A, False)]:
                with self.assertRaises(RuntimeError):
                    g.allow_boot(TX, installed_sha=sha, backup_sha=C, readback=lambda *_: proof)
                self.assertTrue(g.inhibit.exists())

    def test_candidate_verified_and_receipt_archived(self):
        with self.g as g:
            g.begin(TX, A, B)
            g.allow_boot(TX, installed_sha=A, backup_sha=C, readback=lambda a,b: (a,b)==(A,C))
            self.assertFalse(g.inhibit.exists())
            with self.assertRaises(RuntimeError): g.finish(TX, verify_runtime=lambda _: False)
            self.assertTrue(g.active.exists())
            self.assertEqual(g.finish(TX, verify_runtime=lambda sha: sha==A)["phase"], "VERIFIED")
            self.assertFalse(g.active.exists())
            self.assertTrue((self.root/("maintenance.receipt."+TX)/"receipt.json").exists())

    def test_rollback_reasserts_fence_and_pins_backup(self):
        with self.g as g:
            g.begin(TX, A, B)
            g.allow_boot(TX, installed_sha=A, backup_sha=C, readback=lambda *_: True)
            g.inhibit_rollback(TX)
            self.assertTrue(g.inhibit.exists())
            with self.assertRaises(RuntimeError):
                g.allow_boot(TX, installed_sha=B, backup_sha=A, readback=lambda *_: True)
            g.allow_boot(TX, installed_sha=B, backup_sha=C, readback=lambda *_: True)
            self.assertEqual(g.finish(TX, verify_runtime=lambda sha: sha==B)["boot_sha256"], B)

    def test_scope_and_symlink_rejected(self):
        with self.assertRaises(PermissionError): gate.MaintenanceGate(self.root)
        with self.g as g:
            with self.assertRaises(ValueError): g.begin("../escape", A, B)
            g.active.symlink_to(self.root)
            with self.assertRaises(FileExistsError): g.begin(TX,A,B)

    def test_exception_does_not_remove_fence(self):
        with self.assertRaises(ValueError):
            with self.g as g:
                g.begin(TX,A,B)
                raise ValueError("simulated crash")
        self.assertTrue(self.g.inhibit.exists())

if __name__ == "__main__":
    unittest.main()
