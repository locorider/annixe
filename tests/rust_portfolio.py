import unittest
from uuid import uuid4

import rust_access
import rust_api


class Portfolio(unittest.TestCase):
    def setUp(self):
        self.fixture = rust_access.Access()
        self.fixture.setUpClass()
        self.fixture.setUp()
        self.owner = self.fixture.owner
        self.pid = self.owner.pid

    def building(self, roll=""):
        return self.owner.api("properties", {**rust_access.BUILDING, "roll": roll})["id"]

    def audit(self):
        return self.fixture.sql("""
            SELECT property_id, version, changed, object_id IS NULL, request_id
            FROM hf.audit WHERE tenant=:'tenant' AND action='Compared property' ORDER BY event;
        """).splitlines()

    def test_ordered_totals_count_units_once_and_exclude_contacts(self):
        empty = self.building()
        cents = self.building(rust_api.ROLL.splitlines()[0] + "\n"
                              "A-01,0.01,yes,yes\nA-02,0.3,no,no\nA-03,99999999.99,no,no\n")
        did = self.owner.change("upload", upload=("lease.txt", b"Lease\nUnit: B-02\nNet rent monthly: CHF 2350"))["id"]
        self.owner.change(f"doc/{did}", {**rust_access.REVIEW, "unit": "B-02", "rent": "2350"})
        self.owner.change("tenancies", {
            "unit": "B-02", "name": "Celia Tulpen", "email": "celia@example.test", "phone": "",
            "start": "2026-01-01", "end": "",
        })
        self.owner.change("tasks", rust_access.TASK)
        closed = self.owner.change("tasks", {**rust_access.TASK, "title": "Resolved"})["id"]
        self.owner.change("tasks", {"id": closed, "done": True, "note": "Confirmed"})
        before = self.owner.prop
        ids = [cents, self.pid, empty]
        self.assertEqual(self.owner.api("portfolio", {"ids": ids}), {"summaries": [
            {"id": cents, "units": 3, "flagged": 3, "monthly_chf": "100000000.30", "open_tasks": 0},
            {"id": self.pid, "units": 6, "flagged": 5, "monthly_chf": "14350.00", "open_tasks": 1},
            {"id": empty, "units": 0, "flagged": 0, "monthly_chf": "0.00", "open_tasks": 0},
        ]})
        self.owner.refresh()
        self.assertEqual(self.owner.prop, before)
        events = [line.rsplit("|", 1) for line in self.audit()]
        self.assertEqual([row for row, _ in events], [
            f"{cents}|1|f|t", f"{self.pid}|{self.owner.version}|f|t", f"{empty}|1|f|t",
        ])
        self.assertEqual(len({request for _, request in events}), 1)

    def test_full_access_to_every_property_is_required(self):
        extra = self.building()
        ids = {"ids": [self.pid, extra]}
        viewer = self.fixture.client("read")
        reviewer = self.fixture.client("review")
        limited = self.fixture.client("limited")
        did = self.owner.change("upload", upload=("lease.txt", rust_access.LEASE))["id"]
        self.fixture.grant_document(did)
        limited.api("portfolio", {"ids": [self.pid]}, status=403)
        for client in (viewer, reviewer):
            error = client.api("portfolio", ids, status=404)
            self.assertEqual(set(error), {"error"})
        self.assertEqual(self.audit(), [])
        self.fixture.sql("""
            INSERT INTO hf.property_access (tenant, property_id, subject, full_access)
            VALUES (:'tenant', :'extra', 'read', true), (:'tenant', :'extra', 'review', true);
        """, extra=extra)
        expected = self.owner.api("portfolio", ids)
        for client in (viewer, reviewer):
            self.assertEqual(client.api("portfolio", ids), expected)
        self.fixture.sql("""
            UPDATE hf.property_access SET full_access=false
            WHERE tenant=:'tenant' AND property_id=:'extra' AND subject='read';
        """, extra=extra)
        events = self.audit()
        self.assertEqual(set(viewer.api("portfolio", ids, status=403)), {"error"})
        self.assertEqual(self.audit(), events)

    def test_foreign_properties_do_not_yield_partial_results(self):
        org = str(uuid4())
        self.fixture.sql("INSERT INTO hf.members VALUES (:'org','office','owner');", org=org)
        foreign = self.fixture.client("office", org)
        other = foreign.api("properties", rust_access.BUILDING)["id"]
        for client, ids in ((self.owner, [self.pid, other]), (foreign, [other, self.pid])):
            self.assertEqual(set(client.api("portfolio", {"ids": ids}, status=404)), {"error"})
        self.assertEqual(self.audit(), [])

    def test_one_to_six_distinct_properties(self):
        ids = [self.pid] + [self.building() for _ in range(6)]
        for invalid in ([], [self.pid, self.pid], ids, [0], [-1]):
            self.owner.api("portfolio", {"ids": invalid}, status=400)
        for body in ({"ids": ["1"]}, {"ids": [self.pid], "all": True}, {}):
            self.owner.api("portfolio", body, status=422)
        self.assertEqual(self.audit(), [])
        for selected in (ids[:1], ids[:6]):
            summaries = self.owner.api("portfolio", {"ids": selected})["summaries"]
            self.assertEqual([row["id"] for row in summaries], selected)

    def test_failed_last_audit_prevents_disclosure_and_partial_log(self):
        extra = self.building()
        self.fixture.sql("""
            ALTER TABLE hf.audit ADD CONSTRAINT reject_comparison
            CHECK (tenant <> :'tenant' OR property_id <> :'extra' OR action <> 'Compared property') NOT VALID;
        """, extra=extra)
        try:
            status, _, body = self.owner.request("portfolio", {"ids": [self.pid, extra]})
            self.assertTrue(500 <= status < 600)
            self.assertNotIn(b"summaries", body)
        finally:
            self.fixture.sql("ALTER TABLE hf.audit DROP CONSTRAINT reject_comparison;")
        self.assertEqual(self.audit(), [])


if __name__ == "__main__":
    unittest.main()
