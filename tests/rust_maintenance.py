from http.client import HTTPConnection
import json
import unittest

import rust_access

PHOTO = {"width": 2, "height": 1, "pixels": "FF00000000FF"}
TENANCY = {"unit": "A-02", "name": "Test household", "start": "2020-01-01",
           "email": "private@example.test", "phone": "", "end": ""}
REPAIR = {"title": "Kitchen tap", "details": "Leaks when closed", "photo": PHOTO}


class Maintenance(unittest.TestCase):
    def setUp(self):
        self.f = rust_access.Access()
        self.f.setUpClass()
        self.f.setUp()
        self.owner = self.f.owner
        self.path = f"{self.owner.pid}/maintenance"
        self.tid = self.owner.change("tenancies", TENANCY)["id"]

    def list(self):
        result = self.owner.api(self.path)
        self.assertEqual(result["version"], self.owner.version)
        return result

    def change(self, op, status=200, **data):
        return self.owner.change("maintenance", dict(op=op, **data), status=status)

    def invite(self, tid=None):
        return self.change("invite", tenancy=self.tid if tid is None else tid)["code"]

    def portal(self, code, op="view", status=200, extra_headers=None, **fields):
        connection = HTTPConnection(*self.f.server, timeout=10)
        try:
            headers = {"Authorization": "Resident " + code, "Content-Type": "application/json",
                       "Origin": self.f.origin, "X-Housefile": "1", **(extra_headers or {})}
            connection.request("POST", "/api/resident", json.dumps(dict(op=op, **fields)), headers)
            response = connection.getresponse()
            self.assertEqual(response.status, status, f"Resident {op} returned HTTP {response.status}")
            self.assertEqual(response.getheader("cache-control"), "no-store")
            body = response.read()
            if op == "file" and status == 200:
                self.assertIn("attachment", response.getheader("Content-Disposition"))
                return body
            return json.loads(body)
        finally:
            connection.close()

    def test_ownership_controls_and_repair_lifecycle(self):
        for role in ["limited", "read"]:
            client = self.f.client(role)
            client.api(self.path, status=403)
            client.api(self.path, {"op": "create", "unit": "", **REPAIR}, status=403,
                       version=self.owner.version)
        other = rust_access.Access()
        other.setUp()
        other.owner.api(self.path, status=404)
        self.change("create", unit="ZZ", status=400, **REPAIR)
        self.change("create", unit="A-01", tenancy=self.tid, status=400, **REPAIR)
        item = self.change("create", unit="A-02", tenancy=self.tid, **REPAIR)["id"]
        first = self.owner.version
        self.change("assign", id=item, assignee="Repair desk", due="2031-03-09")
        self.owner.api(self.path, {"op": "assign", "id": item, "assignee": "X", "due": "2031-04-02"},
                       status=409, version=first)
        self.change("quote", id=item, contractor="Plumbing", amount="0.0", status=400)
        self.change("quote", id=item, contractor="Plumbing", amount="246.50")
        reviewer = self.f.client("review")
        review = reviewer.api(self.path)["repairs"][0]
        self.assertEqual(review["assignee"], "Repair desk")
        self.assertEqual(review["status"], "Quoted")
        self.assertEqual(review["quotes"][0]["amount"], "246.50")
        quote = review["quotes"][0]["id"]
        for payload in [
            {"op": "approve", "id": item, "quote": quote},
            {"op": "invite", "tenancy": self.tid},
            {"op": "share", "tenancy": self.tid, "file": 1, "enabled": True},
            {"op": "revoke", "tenancy": self.tid},
        ]:
            reviewer.api(self.path, payload, status=403, version=self.owner.version)
        self.change("close", id=item, resolution="Premature", status=400)
        self.change("approve", id=item, quote=42, status=404)
        self.change("approve", id=item, quote=quote)
        self.change("approve", id=item, quote=quote, status=400)
        self.change("close", id=item, resolution="Valve replaced")
        self.change("note", id=item, text="Duplicate", public=False, status=400)
        self.change("reopen", id=item, reason="Still leaking")
        case = self.list()["repairs"][0]
        self.assertEqual(case["accepted"], quote)
        self.assertEqual([step["kind"] for step in case["history"]],
                         ["Management", "Assigned", "Quoted", "Approved", "Completed", "Reopened"])
        self.assertTrue(all(step["at"] for step in case["history"]))

    def test_isolated_household_messages_and_photos(self):
        second = self.owner.change("tenancies", dict(TENANCY, unit="B-01"))["id"]
        code, other = self.invite(), self.invite(second)
        internal = self.change("create", unit="A-02", **REPAIR)["id"]
        self.assertEqual(self.portal(code)["repairs"], [])
        self.portal(code, "create", sequence=0, unit="B-01", status=422, **REPAIR)
        self.portal(code, "reply", sequence=0, id=internal, text="Test", status=404)
        for photo in [dict(PHOTO, width=0), dict(PHOTO, height=321),
                      dict(PHOTO, pixels="abc"), dict(PHOTO, pixels="Z"*12)]:
            self.portal(code, "create", sequence=0, status=400, **dict(REPAIR, photo=photo))
        item = self.portal(code, "create", sequence=0, **REPAIR)["id"]
        self.portal(code, "create", sequence=0, status=409, **REPAIR)
        self.portal(other, "reply", sequence=0, id=item, text="Test", status=404)
        self.assertEqual(self.portal(other)["repairs"], [])
        self.owner.refresh()
        self.change("note", id=item, text="Private repair note", public=False, photo=PHOTO)
        self.change("note", id=item, text="We received your request.", public=True)
        self.change("quote", id=item, amount="251.15", contractor="Private supplier")
        self.portal(code, "reply", id=item, sequence=1, text="Thank you")
        self.owner.refresh()
        portal = self.portal(code)
        self.assertEqual(set(portal), {"expires", "files", "unit", "sequence", "repairs"})
        self.assertEqual(portal["sequence"], 2)
        case, = portal["repairs"]
        self.assertEqual(set(case), {"id", "title", "status", "history"})
        self.assertEqual(case["history"][0]["photo"], PHOTO)
        self.assertEqual([h["kind"] for h in case["history"]], ["Resident", "Management", "Resident"])
        self.assertNotIn("Private", json.dumps(portal))
        self.assertNotIn(TENANCY["email"], json.dumps(portal))
        self.assertNotIn("Kitchen tap", json.dumps(self.owner.prop))
        self.assertNotIn("Kitchen tap", self.owner.api(
            f"{self.owner.pid}/export/record", download=True).decode())
        self.assertNotIn(code, json.dumps(self.list()))
        self.assertNotIn(code, (self.f.fixtures / "server.log").read_text())
        self.assertNotIn(code, self.f.sql("SELECT action FROM hf.audit WHERE tenant=:'tenant';"))
        for sequence in range(2, 26):
            self.portal(code, "create", sequence=sequence, title="Target", details="Room check")
        self.portal(code, "create", sequence=26, status=400, **REPAIR)
        self.assertEqual(self.portal(code)["sequence"], 26)

    def test_resident_grants_expire_on_scope_changes(self):
        previous = self.owner.change("tenancies", dict(TENANCY, start="2019-01-01", end="2019-07-01"))["id"]
        self.change("invite", tenancy=previous, status=404)
        code = self.invite()
        self.portal("invalid", status=401)
        damaged = ("a" if code[0] != "a" else "b") + code[1:]
        self.portal(damaged, status=401)
        self.portal(code, status=403, extra_headers={"Origin": "https://other.test"})
        self.portal(code, status=403, extra_headers={"Sec-Fetch-Site": "cross-site"})
        self.portal(code, status=403, extra_headers={"X-Housefile": "0"})
        self.portal(code, op="approve", status=422, id=1, quote=1)
        self.portal(code, op="view", status=422, tenancy=self.tid)
        self.portal(code)
        replacement = self.invite()
        self.portal(code, status=403)
        self.change("revoke", tenancy=self.tid)
        self.portal(replacement, status=403)
        latest = self.invite()
        self.owner.change("tenancies", dict(TENANCY, id=self.tid, name="Corrected name"))
        self.portal(latest, status=403)
        final = self.invite()
        self.f.sql("UPDATE hf.members SET role='viewer' WHERE tenant=:'tenant' AND subject='office';")
        self.portal(final, status=403)

    def test_only_reviewed_and_explicitly_shared_unit_documents_are_available(self):
        code = self.invite()
        pid = self.owner.pid
        did = self.owner.change("upload", upload=("lease.txt", rust_access.LEASE))["id"]
        self.change("share", tenancy=self.tid, file=did, enabled=True, status=400)
        self.owner.change(f"doc/{did}", dict(rust_access.REVIEW, unit="B-01"))
        self.change("share", tenancy=self.tid, file=did, enabled=True, status=400)
        self.owner.change(f"doc/{did}", rust_access.REVIEW)
        self.portal(code, op="file", file=did, status=404)
        self.change("share", tenancy=self.tid, file=did, enabled=True)
        self.assertEqual(self.portal(code)["files"], [{"id": did, "name": "lease.txt"}])
        self.assertEqual(self.portal(code, op="file", file=did), rust_access.LEASE)
        self.change("share", tenancy=self.tid, file=did, enabled=False)
        self.portal(code, op="file", file=did, status=404)
        self.change("share", tenancy=self.tid, file=did, enabled=True)
        self.owner.change(f"doc/{did}", rust_access.REVIEW)
        self.portal(code, op="file", file=did, status=404)
        self.change("share", tenancy=self.tid, file=did, enabled=True)
        self.owner.change(f"doc/{did}", {"remove": True})
        self.assertEqual(self.portal(code)["files"], [])
        self.assertEqual(self.owner.api(f"{pid}/maintenance")["households"][0]["grant"]["files"], [])


if __name__ == "__main__":
    unittest.main()
