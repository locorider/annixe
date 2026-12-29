from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import os
from pathlib import Path
import ssl
import stat
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("annixe_mail", Path(__file__).resolve().parents[1] / "scripts/mailbox.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
MESSAGE = b"From: sender@example.test\r\nSubject: Sample report\r\n\r\nExample"


class MailboxTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("socket.create_connection", side_effect=AssertionError("No network in tests")))
        path = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.stage = path / "staging"
        self.stage.mkdir(mode=0o700)
        self.secret = path / "test-secret"
        self.secret.write_bytes(b"fictional\n")
        self.secret.chmod(0o600)
        self.config = {
            "ANNIXE_MAILBOX_ENABLED": "1", "ANNIXE_MAILBOX_HOST": "imap.example.test",
            "ANNIXE_MAILBOX_ACCOUNT": "owner@example.test", "ANNIXE_MAILBOX_FOLDER": "Review queue",
            "ANNIXE_MAILBOX_TOKEN_FILE": str(self.secret), "ANNIXE_MAILBOX_STAGE": str(self.stage)
        }
        self.tls = self.enterContext(patch.object(bridge, "BoundedIMAP"))
        self.client = self.tls.return_value.__enter__.return_value
        self.client.capabilities = ("IMAP4REV1", "AUTH=XOAUTH2")
        self.client.authenticate.return_value = ("OK", [b""])
        self.client.select.return_value = ("OK", [b"1"])
        self.client.response.return_value = ("UIDVALIDITY", [b"50"])
        self.uids = [b"73"]
        self.client.uid.side_effect = self.uid

    def uid(self, command, uid, *args):
        if command == "SEARCH":
            self.assertIsNone(uid)
            self.assertEqual(args, ("UNDELETED", "SMALLER", "1048577"))
            return "OK", [b" ".join(self.uids)]
        self.assertEqual(command, "FETCH")
        self.assertEqual(args, ("(UID RFC822.SIZE BODY.PEEK[]<0.1048576>)",))
        start = b"1 (BODY[]<0> {%d}" % len(MESSAGE)
        return "OK", [(start, MESSAGE), b" UID %s RFC822.SIZE %d)" % (uid, len(MESSAGE))]

    def test_tls_oauth_examine_and_exact_private_bytes(self):
        self.assertEqual(bridge.run(self.config), 1)
        self.assertEqual(self.tls.call_args.args, ("imap.example.test", 993))
        context = self.tls.call_args.kwargs["ssl_context"]
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertGreaterEqual(context.minimum_version, ssl.TLSVersion.TLSv1_2)
        mechanism, respond = self.client.authenticate.call_args.args
        self.assertEqual(mechanism, "XOAUTH2")
        self.assertEqual(respond(b""), b"user=owner@example.test\x01auth=Bearer fictional\x01\x01")
        self.assertEqual(respond(b"error"), b"")
        self.client.select.assert_called_once_with('"Review queue"', readonly=True)
        self.client.response.assert_called_once_with("UIDVALIDITY")
        self.assertEqual([call[0] for call in self.client.method_calls],
                         ["authenticate", "select", "response", "uid", "uid"])
        file, = self.stage.iterdir()
        self.assertRegex(file.name, r"^[0-9a-f]{64}\.eml$")
        self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
        self.assertEqual(file.read_bytes(), MESSAGE)

    def test_scoped_dedup_and_new_uidvalidity(self):
        self.assertEqual(bridge.run(self.config), 1)
        self.assertEqual(bridge.run(self.config), 0)
        self.assertEqual(self.client.uid.call_count, 3)
        for key in ("HOST", "FOLDER", "ACCOUNT"):
            self.assertEqual(bridge.run({**self.config, "ANNIXE_MAILBOX_" + key: "other.example.test"}), 1)
        self.client.response.return_value = ("UIDVALIDITY", [b"51"])
        self.assertEqual(bridge.run(self.config), 1)

    def test_explicit_opt_in_and_protected_files(self):
        for changes in [
            {"ENABLED": "0"}, {"HOST": "imap://server"}, {"ACCOUNT": "name\x01secret"},
            {"FOLDER": "InBoX"}, {"FOLDER": ""}, {"FOLDER": "Inbox "}, {"FOLDER": 'box"\r\n'},
            {"STAGE": "relative"}, {"STAGE": str(bridge.ROOT)}
        ]:
            with self.assertRaises(ValueError):
                bridge.run({**self.config, **{"ANNIXE_MAILBOX_" + k: v for k,v in changes.items()}})
        self.secret.chmod(0o644)
        with self.assertRaises(ValueError):
            bridge.run(self.config)
        self.secret.chmod(0o600)
        self.stage.chmod(0o755)
        with self.assertRaises(ValueError):
            bridge.run(self.config)
        self.stage.chmod(0o700)
        for kind, target in (("TOKEN_FILE", self.secret), ("STAGE", self.stage)):
            link = self.stage.parent / kind
            link.symlink_to(target)
            with self.assertRaises(OSError):
                bridge.run({**self.config, "ANNIXE_MAILBOX_" + kind: str(link)})
        self.tls.assert_not_called()

    def test_limits_and_partial_messages(self):
        self.client.select.return_value = ("OK", [b"501"])
        with self.assertRaises(ValueError):
            bridge.run(self.config)
        self.client.uid.assert_not_called()
        self.client.select.return_value = ("OK", [b"20"])
        self.uids = [str(n).encode() for n in range(1, 21)]
        self.assertEqual(bridge.run(self.config), 10)
        self.assertEqual(len(list(self.stage.iterdir())), 10)
        self.client.uid.side_effect = [("OK", [b"100"]), ("OK", [(b"1 (UID 100 RFC822.SIZE 12 BODY[]<0> {3}", b"abc"), b")"])]
        with self.assertRaises(ValueError):
            bridge.run(self.config)
        self.assertEqual(len(list(self.stage.iterdir())), 10)
        with patch.object(bridge, "MAX_STAGED", 10):
            self.client.uid.side_effect = self.uid
            with self.assertRaises(ValueError):
                bridge.run(self.config)

    def test_no_credential_or_message_logs(self):
        self.client.authenticate.side_effect = RuntimeError("owner@example.test fictional Sample report")
        log = io.StringIO()
        with patch.dict(os.environ, self.config, clear=True), redirect_stderr(log), redirect_stdout(log):
            with patch.object(bridge.sys, "argv", ["mailbox.py", "forbidden"]):
                self.assertEqual(bridge.main(), 2)
            self.tls.assert_not_called()
            with patch.object(bridge.sys, "argv", ["mailbox.py"]):
                self.assertEqual(bridge.main(), 1)
        self.assertNotRegex(log.getvalue(), "owner|fictional|Sample|example.test|Review queue")
        self.client.select.assert_not_called()


if __name__ == "__main__":
    unittest.main()
