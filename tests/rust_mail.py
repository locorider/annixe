import base64
from email.message import EmailMessage
from hashlib import sha256
from pathlib import Path
import unittest

import rust_access
from rust_intelligence import pdf


def message():
    msg = EmailMessage()
    msg["From"] = "Team <sender@example.test>"
    msg["To"] = "owner@example.test"
    msg["Subject"] = "Mietprüfung · B-01"
    msg["Message-ID"] = "<mail-test@example.test>"
    msg["Date"] = "Tue, 29 Dec 2026 13:30:00 +0100"
    return msg


class Mail(unittest.TestCase):
    def setUp(self):
        self.case = rust_access.Access()
        self.case.setUpClass()
        self.case.setUp()
        self.owner, self.pid = self.case.owner, self.case.pid

    def preview(self, data, *, actor=None, status=200, name="incoming.eml", revision=None):
        return (actor or self.owner).api(
            f"{self.pid}/mail", upload=(name, data), status=status,
            version=self.owner.version if revision is None else revision)

    def test_multipart_selection_and_review(self):
        msg = message()
        msg.set_content("MailBoxMarker · Prüfen", charset="iso-8859-1", cte="quoted-printable")
        msg.add_alternative('<img src="https://example.test/pixel">Do not select', subtype='html')
        msg.add_attachment(rust_access.LEASE, maintype="text", subtype="plain", filename="lease.txt")
        receipt = pdf("Deposit receipt")
        msg.add_attachment(receipt, maintype="application", subtype="pdf", filename="B-01.pdf")
        msg.add_attachment(b"binary", maintype="application", subtype="octet-stream", filename="unsupported.zip")
        raw = msg.as_bytes()
        before = self.owner.version
        data = self.preview(raw, actor=self.case.client("review"))
        self.assertEqual(data["headers"]["Subject"], msg["Subject"])
        self.assertEqual(data["headers"]["Message-ID"], msg["Message-ID"])
        self.assertEqual(data["sha256"], sha256(raw).hexdigest())
        self.assertEqual(data["body"], "MailBoxMarker · Prüfen")
        self.assertFalse(data["converted_html"])
        self.assertEqual(data["skipped"], 1)
        lease, deposit = data["attachments"]
        self.assertEqual(deposit["sha256"], sha256(receipt).hexdigest())
        self.assertEqual(base64.b64decode(deposit["base64"]), receipt)
        self.owner.refresh()
        self.assertEqual(self.owner.version, before)
        self.assertEqual(self.owner.prop["docs"], [])
        did = self.owner.change("upload", upload=(lease["name"], base64.b64decode(lease["base64"])))["id"]
        self.assertEqual(len(self.owner.prop["docs"]), 1)
        self.assertFalse(self.owner.prop["docs"][0]["reviewed"])
        self.owner.change(f"doc/{did}", rust_access.REVIEW)
        self.assertTrue(self.owner.prop["docs"][0]["reviewed"])
        audit = self.case.sql("SELECT action FROM hf.audit WHERE tenant=:'tenant';")
        self.assertIn("Previewed email", audit)
        self.assertNotIn("MailBoxMarker", audit)
        self.assertNotIn("MailBoxMarker", (Path(self.case.fixtures) / "server.log").read_text())

    def test_html_only_and_nested_message(self):
        msg = message()
        msg.set_content('<html><head><title>Hidden</title></head><body><p>Text &amp; facts</p>'
                        '<img src="https://example.test/pixel"><script>ignored()</script>'
                        '<style>.test{color:red}</style></body></html>', subtype="html")
        nested = message()
        nested.set_content("A different recipient")
        msg.add_attachment(nested, filename="other.eml")
        msg.add_attachment(b"hello", maintype="application", subtype="pdf", filename="fake.pdf")
        msg.add_attachment(b"File", maintype="text", subtype="plain", filename="../../a.txt")
        data = self.preview(msg.as_bytes())
        self.assertTrue(data["converted_html"])
        self.assertEqual(data["body"], "Text & facts")
        self.assertEqual(data["skipped"], 2)
        file, = data["attachments"]
        self.assertNotIn("/", file["name"])
        self.assertFalse(file["name"].startswith("."))

    def test_permissions_revision_and_limits(self):
        msg = message()
        msg.set_content("Read-only sample")
        raw = msg.as_bytes()
        for actor in ["read", "limited"]:
            self.preview(raw, actor=self.case.client(actor), status=403)
        self.preview(raw, revision=0, status=409)
        self.preview(raw, name="wrong.txt", status=400)
        self.preview(b"random text", status=400)
        self.preview(b"x" * (1024 * 1024 + 1), status=400)
        self.preview(b"From: a@example.test\nFrom: b@example.test\n\nNo", status=400)
        for i in range(21):
            msg.add_attachment(b"file", maintype="text", subtype="plain", filename=f"file{i}.txt")
        self.preview(msg.as_bytes(), status=400)


if __name__ == "__main__":
    unittest.main()
