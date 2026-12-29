from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from urllib.parse import urlsplit
from uuid import uuid4

import rust_api


BUILDING = {
    "name": "Cedar Square", "owner": "Amber Estates", "city": "Bern",
    "manager": "Canopy Management", "roll": rust_api.ROLL,
}
LEASE = b"Lease\nUnit: A-02\nMonthly net rent: CHF 1960.00\nCornflower"
PRIVATE = b"Rent adjustment\nUnit: A-02\nMonthly net rent: CHF 2020.00\nChrysanthemum"
TASK = {"unit": "A-02", "title": "Verify snowdrop clause", "assignee": "Manager", "due": "2027-02-14"}
REVIEW = {"category": "Lease", "unit": "A-02", "rent": "1960.00", "date": ""}


class Access(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixtures = Path(os.environ["HF_FIXTURES"])
        cls.origin = os.environ["HOUSEFILE_ORIGIN"]
        endpoint = urlsplit(cls.origin)
        if (not cls.fixtures.match("/tmp/hf-test.????????")
                or os.environ.get("PGHOST") != str(cls.fixtures / "socket")
                or os.environ.get("PGDATABASE") != "housefile"
                or os.environ.get("PGUSER") != "hf_dev_admin"
                or endpoint.scheme != "http" or endpoint.hostname != "127.0.0.1"):
            raise RuntimeError("Run these checks in the isolated cluster from scripts/dev.sh test.")
        cls.server = (endpoint.hostname, endpoint.port)

    def sql(self, statement, **params):
        command = ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"]
        for key, value in {"tenant": self.tenant, **params}.items():
            command.extend(["-v", f"{key}={value}"])
        return subprocess.check_output(command, input=statement, text=True, timeout=10).strip()

    def client(self, actor, tenant=None):
        client = rust_api.OwnerReview()
        client.origin, client.server = self.origin, self.server
        client.token = subprocess.check_output([
            sys.executable, rust_api.ROOT / "scripts/dev-token.py",
            self.fixtures / "signing.pem", tenant or self.tenant, actor,
        ], text=True, timeout=10).strip()
        return client

    def setUp(self):
        self.tenant = str(uuid4())
        self.sql("""
            INSERT INTO hf.members (tenant, subject, role) VALUES
                (:'tenant', 'office', 'owner'), (:'tenant', 'review', 'reviewer'),
                (:'tenant', 'read', 'viewer'), (:'tenant', 'limited', 'reviewer');
        """)
        self.owner = self.client("office")
        self.owner.pid = self.pid = self.owner.api("properties", BUILDING)["id"]
        self.owner.refresh()
        self.sql("""
            INSERT INTO hf.property_access (tenant, property_id, subject, full_access) VALUES
                (:'tenant', :'pid', 'review', true), (:'tenant', :'pid', 'read', true),
                (:'tenant', :'pid', 'limited', false);
        """, pid=self.pid)

    def grant_document(self, did):
        self.sql("""
            INSERT INTO hf.document_access (tenant, property_id, document_id, subject)
            VALUES (:'tenant', :'pid', :'did', 'limited');
        """, pid=self.pid, did=did)

    def test_request_controls_and_audit_correlation(self):
        auth = {"Authorization": "Bearer " + self.owner.token}
        headers = {**auth, "X-Housefile": "1"}
        supplied = str(uuid4())
        for provided, expected in [
            ({"X-Housefile": "1"}, 401), (auth, 403),
            ({**headers, "Origin": "https://other.test"}, 403),
            ({**headers, "Sec-Fetch-Site": "cross-site"}, 403),
            ({**headers, "X-Request-Id": supplied}, 200),
        ]:
            connection = HTTPConnection(*self.server, timeout=10)
            try:
                connection.request("GET", "/api/state", headers=provided)
                response = connection.getresponse()
                body = response.read()
                self.assertEqual(response.status, expected)
                self.assertEqual(response.getheader("Cache-Control"), "no-store")
                self.assertEqual(response.getheader("X-Content-Type-Options"), "nosniff")
                self.assertIn("frame-ancestors 'none'", response.getheader("Content-Security-Policy"))
                if expected != 200:
                    self.assertNotIn(BUILDING["owner"].encode(), body)
                    continue
                request_id = response.getheader("X-Request-Id")
                self.assertNotEqual(request_id, supplied)
                self.assertEqual(self.sql("""
                    SELECT count(*) FROM hf.audit WHERE tenant=:'tenant' AND actor='office'
                    AND request_id=:'request' AND NOT changed;
                """, request=request_id), "1")
            finally:
                connection.close()

    def test_rejections_are_bounded_and_do_not_log_payloads(self):
        marker = "IdentityAndDocumentSentinel"
        path = f"{self.pid}/search"
        status, _, body = self.owner.request(path, {"query": marker, "generate": True})
        self.assertEqual(status, 422)
        self.assertNotIn(marker.encode(), body)
        status, _, _ = self.owner.request(path, {"query": marker * 55000})
        self.assertEqual(status, 413)
        self.owner.api(f"{self.pid}/tasks", TASK, status=409)
        self.owner.api(f"{self.pid}/upload", version=self.owner.version,
                       upload=("unexpected.pdf", b"%PDF-1.5"), status=400)
        self.owner.api(f"{self.pid}/upload", version=self.owner.version,
                       upload=("text.txt", b"x" * (1024 * 1024 + 1)), status=400)
        self.owner.change("upload", upload=("private.txt", marker.encode()))
        for _ in range(22):
            status, _, _ = self.owner.request(path, {"query": marker})
            if status == 429:
                break
            self.assertEqual(status, 200)
        self.assertEqual(status, 429)
        self.client("read").api("state")
        logs = (self.fixtures / "server.log").read_text()
        self.assertIn("/api/{pid}/search", logs)
        for value in (self.owner.token, marker, BUILDING["owner"], "private.txt"):
            self.assertNotIn(value, logs)
        self.assertNotIn(marker, self.sql("SELECT action FROM hf.audit WHERE tenant=:'tenant';"))

    def test_same_unit_and_subject_in_different_tenants(self):
        other = str(uuid4())
        self.sql("INSERT INTO hf.members VALUES (:'other', 'office', 'owner');", other=other)
        second = self.client("office", other)
        second.pid = second.api("properties", {**BUILDING, "owner": "Juniper Trust"})["id"]
        second.refresh()
        self.owner.change("upload", upload=("rent.txt", LEASE))
        second.change("upload", upload=("rent.txt", PRIVATE))
        for own, foreign, marker in [
            (self.owner, second, "Chrysanthemum"), (second, self.owner, "Cornflower"),
        ]:
            state = own.api("state")
            prop, = state["properties"]
            self.assertEqual(prop["access"], "owner")
            self.assertEqual(prop["owner"], own.prop["owner"])
            self.assertNotIn(foreign.prop["owner"], json.dumps(state))
            self.assertEqual(own.row("A-02")["unit"], "A-02")
            self.assertEqual(own.api(f"{own.pid}/search", {"query": marker})["hits"], [])
            foreign_id = foreign.prop["docs"][0]["id"]
            for path in [f"{foreign.pid}/doc/{foreign_id}?download=1",
                         f"{own.pid}/doc/{foreign_id}", f"{foreign.pid}/export/record"]:
                own.api(path, status=404)
            own.api(f"{foreign.pid}/search", {"query": marker}, status=404)
            own.api(f"{foreign.pid}/tasks", TASK, version=foreign.version, status=404)

        outsider = self.client("absent")
        outsider.api("state", status=403)
        outsider.token = "invalid"
        outsider.api("state", status=401)

    def test_full_access_respects_member_role(self):
        reviewer = self.client("review")
        reviewer.pid = self.pid
        reviewer.refresh()
        self.assertEqual(reviewer.prop["access"], "reviewer")
        did = reviewer.change("upload", upload=("lease.txt", LEASE))["id"]
        reviewer.change(f"doc/{did}", REVIEW)
        reviewer.change("tasks", TASK)
        reviewer.change("baseline", {})
        viewer = self.client("read")
        state = viewer.api("state")
        self.assertEqual(state["role"], "viewer")
        self.assertIn("expires_at", state)
        prop, = state["properties"]
        self.assertEqual(prop["access"], "viewer")
        self.assertEqual(prop["rows"], reviewer.prop["rows"])
        self.assertTrue(prop["docs"][0]["reviewed"])
        self.assertEqual(prop["tasks"][0]["title"], TASK["title"])
        path = f"{self.pid}/doc/{did}"
        self.assertEqual(viewer.api(path + "?download=1", download=True), LEASE)
        for client in (viewer, reviewer):
            client.api("properties", BUILDING, status=403)
            client.api(f"{self.pid}/roll", {"roll": rust_api.ROLL}, version=reviewer.version, status=403)
            client.api(path, {"remove": True}, version=reviewer.version, status=403)
            for kind in ("record", "roll", "report"):
                client.api(f"{self.pid}/export/{kind}", status=403)
        self.assert_read_only(viewer, did, reviewer.version)
        self.owner.refresh()
        self.assertEqual(self.owner.version, reviewer.version)
        self.sql("DELETE FROM hf.members WHERE tenant=:'tenant' AND subject='review';")
        reviewer.api("state", status=403)
        reviewer.api(path + "?download=1", status=403)
        reviewer.api(f"{self.pid}/tasks", TASK, version=reviewer.version, status=403)

    def assert_read_only(self, client, did, version):
        for route, data in [(f"doc/{did}", REVIEW), ("tasks", TASK), ("baseline", {})]:
            client.api(f"{self.pid}/{route}", data, version=version, status=403)
        client.api(f"{self.pid}/upload", upload=("notes.txt", b"Notes"), version=version, status=403)

    def test_granted_document_only_and_immediate_revocation(self):
        self.owner.change("baseline", {})
        self.owner.change("tasks", TASK)
        allowed = self.owner.change("upload", upload=("lease.txt", LEASE))["id"]
        hidden = self.owner.change("upload", upload=("secret.txt", PRIVATE))["id"]
        self.grant_document(allowed)
        limited = self.client("limited")
        state = limited.api("state")
        self.assertEqual(state["role"], "reviewer")
        prop, = state["properties"]
        self.assertEqual(prop["access"], "documents")
        self.assertEqual([d["id"] for d in prop["docs"]], [allowed])
        for field in ("rows", "tasks", "events", "changes", "unmatched"):
            self.assertEqual(prop[field], [])
        self.assertIsNone(prop["baseline"])
        self.assertEqual(prop["version"], 0)
        self.assertEqual((prop["owner"],prop["manager"]), ("",""))
        for marker in ("secret.txt", TASK["title"], str(hidden)):
            self.assertNotIn(marker, json.dumps(state))
        path = f"{self.pid}/doc/{allowed}"
        self.assertEqual(limited.api(path + "?download=1", download=True), LEASE)
        limited.api(f"{self.pid}/doc/{hidden}", status=404)
        limited.api(f"{self.pid}/doc/{hidden}?download=1", status=404)
        search = f"{self.pid}/search"
        self.assertEqual(limited.api(search, {"query": "Chrysanthemum"})["hits"], [])
        hits = limited.api(search, {"query": "Cornflower"})["hits"]
        self.assertEqual([hit["doc_id"] for hit in hits], [allowed])
        limited.api(f"{self.pid}/export/record", status=403)
        self.assert_read_only(limited, allowed, self.owner.version)
        self.sql("DELETE FROM hf.document_access WHERE tenant=:'tenant' AND subject='limited';")
        limited.api(path + "?download=1", status=404)
        self.assertEqual(limited.api(search, {"query": "Cornflower"})["hits"], [])
        self.sql("DELETE FROM hf.property_access WHERE tenant=:'tenant' AND subject='limited';")
        self.assertEqual(limited.api("state")["properties"], [])
        changes = self.sql("""
            SELECT relation, operation FROM hf.access_history
            WHERE coalesce(previous, replacement)->>'tenant'=:'tenant'
              AND coalesce(previous, replacement)->>'subject'='limited'
            ORDER BY event;
        """)
        self.assertEqual(changes.splitlines(), [
            "members|INSERT", "property_access|INSERT", "document_access|INSERT",
            "document_access|DELETE", "property_access|DELETE",
        ])
        limited.api(search, {"query": "Cornflower"}, status=404)
        limited.api(path, status=404)

    def test_database_boundaries_and_ciphertexts(self):
        allowed = self.owner.change("upload", upload=("lease.txt", LEASE))["id"]
        self.owner.change("upload", upload=("secret.txt", PRIVATE))
        self.owner.change("tasks", TASK)
        self.grant_document(allowed)
        counts = self.sql("""
            BEGIN;
            SET LOCAL ROLE housefile_api;
            SELECT count(*) FROM hf.properties;
            SET LOCAL hf.tenant = :'tenant';
            SET LOCAL hf.actor = 'office';
            SELECT count(*) FROM hf.properties;
            SELECT count(*) FROM hf.documents;
            SET LOCAL hf.actor = 'limited';
            SELECT count(*) FROM hf.registers;
            SELECT count(event) FROM hf.audit;
            SELECT id FROM hf.documents;
            SELECT has_any_column_privilege('hf.audit','UPDATE'),
                   has_table_privilege('hf.audit','DELETE,TRUNCATE'),
                   has_table_privilege('hf.members','INSERT,UPDATE,DELETE');
            ROLLBACK;
        """)
        self.assertEqual(counts.splitlines(), ["0", "1", "2", "0", "0", str(allowed), "f|f|f"])
        encoded = self.sql("""
            SELECT encode(header,'hex') FROM hf.properties WHERE tenant=:'tenant'
            UNION ALL SELECT encode(data,'hex') FROM hf.registers WHERE tenant=:'tenant'
            UNION ALL SELECT encode(metadata,'hex') FROM hf.documents WHERE tenant=:'tenant'
            UNION ALL SELECT encode(original,'hex') FROM hf.documents WHERE tenant=:'tenant';
        """)
        self.assertEqual(len(encoded.splitlines()), 6)
        events = self.sql("SELECT action FROM hf.audit WHERE tenant=:'tenant';")
        self.assertTrue(events)
        for marker in [BUILDING["owner"], TASK["title"], "lease.txt", "secret.txt",
                       "Cornflower", "Chrysanthemum"]:
            self.assertNotIn(marker.encode(), bytes.fromhex(encoded))
            self.assertNotIn(marker, events)

    def test_an_audit_failure_rolls_back_the_write(self):
        initial = self.owner.version
        self.owner.change("tasks", TASK)
        self.owner.api(f"{self.pid}/tasks", TASK, version=initial, status=409)
        count = """
            SELECT count(*) FROM hf.audit WHERE tenant=:'tenant' AND property_id=:'pid'
            AND changed AND actor='office' AND version > :'initial' AND request_id IS NOT NULL;
        """
        self.assertEqual(self.sql(count, pid=self.pid, initial=initial), "1")
        # Reject only new write events for this fixture, leaving prior history readable.
        self.sql("""
            ALTER TABLE hf.audit ADD CONSTRAINT test_reject_event
            CHECK (tenant <> :'tenant' OR NOT changed) NOT VALID;
        """)
        try:
            status, _, body = self.owner.request(f"{self.pid}/tasks", TASK, version=self.owner.version)
            self.assertTrue(500 <= status < 600, f"Expected a failed write, got {status}")
            self.assertNotIn(b"test_reject_event", body)
        finally:
            self.sql("ALTER TABLE hf.audit DROP CONSTRAINT test_reject_event;")
        self.owner.refresh()
        self.assertEqual(self.owner.version, initial + 1)
        self.assertEqual(len(self.owner.prop["tasks"]), 1)
        self.assertEqual(self.sql(count, pid=self.pid, initial=initial), "1")


if __name__ == "__main__":
    unittest.main()
