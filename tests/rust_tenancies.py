from concurrent.futures import ThreadPoolExecutor
import json
from threading import Barrier
import unittest
from uuid import uuid4

import rust_access
import rust_api


LEASE = {
    "unit": "A-02", "name": "Zoë Edelweiss", "email": "zoe+private@example.test",
    "phone": "+41 (0)44 123 98 76", "start": "2024-02-29", "end": "",
}


class Tenancies(unittest.TestCase):
    def setUp(self):
        self.fixture = rust_access.Access()
        self.fixture.setUpClass()
        self.fixture.setUp()
        self.owner = self.fixture.owner
        self.pid = self.owner.pid
        self.path = f"{self.pid}/tenancies"

    def rows(self):
        result = self.owner.api(self.path)
        self.assertEqual(result["version"], self.owner.version)
        return result["tenancies"]

    def test_dates_history_and_rent_roll_changes(self):
        self.assertEqual(self.rows(), [])
        initial = self.owner.version
        self.owner.api(self.path, LEASE, status=409)
        created = self.owner.change("tenancies", {**LEASE, "unit": " a-02 "})
        self.assertEqual(created["version"], initial + 1)
        current = {**LEASE, "id": created["id"]}
        self.assertEqual(self.rows(), [current])
        self.owner.api(self.path, current, version=initial, status=409)
        self.owner.change("tenancies", {**current, "unit": "A-01"}, status=400)
        self.owner.change("tenancies", {**LEASE, "start": "2032-04-02"}, status=400)

        prior = {**LEASE, "start": "2024-01-01", "end": "2024-02-29", "phone": "", "email": ""}
        self.owner.change("tenancies", prior, status=400)
        prior["end"] = "2024-02-28"
        prior["id"] = self.owner.change("tenancies", prior)["id"]
        self.owner.change("tenancies", {**current, "start": prior["end"]}, status=400)
        second = {**LEASE, "unit": "A-01", "start": "2031-02-01", "end": "2031-02-01"}
        second["id"] = self.owner.change("tenancies", second)["id"]
        self.assertEqual(self.rows(), [second, current, prior])

        roll = "\n".join(line for line in rust_api.ROLL.splitlines() if not line.startswith("A-02,"))
        self.owner.change("roll", {"roll": roll})
        ended = {**current, "end": "2026-10-31"}
        self.owner.change("tenancies", {**ended, "phone": ""}, status=400)
        self.owner.change("tenancies", ended)
        self.owner.change("tenancies", current, status=400)
        self.owner.change("tenancies", {**LEASE, "start": "2026-11-01"}, status=400)
        self.assertEqual(self.rows(), [second, ended, prior])
        self.owner.change("roll", {"roll": rust_api.ROLL})
        following = {**LEASE, "start": "2026-11-01"}
        following["id"] = self.owner.change("tenancies", following)["id"]
        self.assertEqual(self.rows(), [second, following, ended, prior])

    def test_validation_is_atomic(self):
        for patch in [
            {"name": " "}, {"name": "a\nb"}, {"name": "x" * 121}, {"unit": "X-04"},
            {"email": "nobody"}, {"email": "a@b@example.org"}, {"email": "x@y..z"},
            {"email": "a@example.test\nbcc:someone"}, {"email": "x" * 255 + "@example.test"},
            {"phone": "12"}, {"phone": "+" + "0" * 16}, {"phone": "9000-000x42"},
            {"start": ""}, {"start": "0000-01-01"}, {"start": "2026-02-29"},
            {"end": "2024-02-28"}, {"end": "2026-04-31"}, {"end": "2026-4-01"},
        ]:
            with self.subTest(patch=patch):
                self.owner.change("tenancies", {**LEASE, **patch}, status=400)
        self.owner.change("tenancies", {**LEASE, "id": 42}, status=404)
        self.owner.change("tenancies", {"id": 42, "remove": False}, status=400)
        self.owner.change("tenancies", {"id": 42, "remove": True}, status=404)
        for data in ({**LEASE, "extra": "bad"}, {**LEASE, "remove": True, "id": 42}, {"remove": True}):
            self.owner.change("tenancies", data, status=422)
        self.assertEqual(self.rows(), [])

    def test_property_roles_revocation_and_owner_erasure(self):
        reviewer = self.fixture.client("review")
        created = reviewer.api(self.path, LEASE, version=self.owner.version)
        lease = {**LEASE, "id": created["id"]}
        self.assertEqual(reviewer.api(self.path)["tenancies"], [lease])
        updated = {**lease, "name": "Mira Edelweiss"}
        reviewer.api(self.path, updated, version=created["version"])
        self.owner.refresh()
        self.assertEqual(self.rows(), [updated])
        removal = {"id": lease["id"], "remove": True}
        reviewer.api(self.path, removal, version=self.owner.version, status=403)
        for actor in ("read", "limited"):
            client = self.fixture.client(actor)
            client.api(self.path, status=403)
            client.api(self.path, updated, version=self.owner.version, status=403)
        self.fixture.sql("""
            UPDATE hf.property_access SET full_access=false
            WHERE tenant=:'tenant' AND subject='review';
        """)
        reviewer.api(self.path, status=403)
        reviewer.api(self.path, updated, version=self.owner.version, status=403)
        self.fixture.sql("DELETE FROM hf.property_access WHERE tenant=:'tenant' AND subject='review';")
        reviewer.api(self.path, status=404)
        self.fixture.sql("DELETE FROM hf.members WHERE tenant=:'tenant' AND subject='review';")
        reviewer.api(self.path, status=403)
        self.owner.api(self.path, removal, version=created["version"], status=409)
        self.owner.change("tenancies", removal)
        self.owner.change("tenancies", removal, status=404)
        self.assertEqual(self.rows(), [])
        events = self.fixture.sql("""
            SELECT action, actor, object_id FROM hf.audit
            WHERE tenant=:'tenant' AND action LIKE '%tenanc%' ORDER BY event;
        """)
        self.assertEqual(events.splitlines(), [
            f"Added tenancy|review|{lease['id']}", "Viewed tenancies|review|",
            f"Updated tenancy|review|{lease['id']}", "Viewed tenancies|office|",
            f"Removed tenancy|office|{lease['id']}", "Viewed tenancies|office|",
        ])

    def test_isolation_across_organizations_and_properties(self):
        lease_id = self.owner.change("tenancies", LEASE)["id"]
        other = str(uuid4())
        self.fixture.sql("INSERT INTO hf.members VALUES (:'other','office','owner');", other=other)
        foreign = self.fixture.client("office", other)
        foreign.api(self.path, status=404)
        foreign.api(self.path, LEASE, version=self.owner.version, status=404)
        for client in (foreign, self.owner):
            pid = client.api("properties", rust_access.BUILDING)["id"]
            path = f"{pid}/tenancies"
            self.assertEqual(client.api(path)["tenancies"], [])
            client.api(path, {**LEASE, "id": lease_id}, version=1, status=404)
            client.api(path, {"id": lease_id, "remove": True}, version=1, status=404)
            client.api(path, {**LEASE, "name": "Other household"}, version=1)
        self.assertEqual(self.rows(), [{**LEASE, "id": lease_id}])

    def test_contacts_stay_out_of_shared_surfaces(self):
        self.owner.change("tenancies", LEASE)
        self.owner.change("baseline", {})
        self.owner.change("tasks", rust_access.TASK)
        did = self.owner.change("upload", upload=("lease.txt", rust_access.LEASE))["id"]
        self.assertEqual(self.rows()[0]["name"], LEASE["name"])
        self.assertEqual(self.owner.api(f"{self.pid}/search", {"query": "Edelweiss"})["hits"], [])
        shared = [
            self.owner.api(f"{self.pid}/doc/{did}?download=1", download=True),
            self.fixture.sql("SELECT action FROM hf.audit WHERE tenant=:'tenant';").encode(),
            (self.fixture.fixtures / "server.log").read_bytes(),
            bytes.fromhex(self.fixture.sql("SELECT encode(data,'hex') FROM hf.registers WHERE tenant=:'tenant';")),
        ]
        for client in (self.owner, self.fixture.client("read"), self.fixture.client("limited")):
            shared.append(json.dumps(client.api("state"), ensure_ascii=False).encode())
        for kind in ("record", "report", "roll"):
            shared.append(self.owner.api(f"{self.pid}/export/{kind}", download=True))
        for body in shared:
            for marker in ["Edelweiss", LEASE["email"], LEASE["phone"], LEASE["start"]]:
                self.assertNotIn(marker.encode(), body)

    def test_concurrent_creation_has_one_winner(self):
        gate = Barrier(2)

        def create(name):
            gate.wait(timeout=5)
            return self.owner.request(self.path, {**LEASE, "name": name}, version=self.owner.version)[0]

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(create, ("One", "Two"))), [200, 409])
        self.owner.refresh()
        self.assertEqual(len(self.rows()), 1)

    def test_audit_failure_blocks_read_and_rolls_back_erasure(self):
        lease_id = self.owner.change("tenancies", LEASE)["id"]
        before = self.owner.version
        self.fixture.sql("""
            ALTER TABLE hf.audit ADD CONSTRAINT reject_tenancy_event
            CHECK (tenant <> :'tenant' OR action NOT LIKE '%tenanc%') NOT VALID;
        """)
        try:
            for data in (None, {"id": lease_id, "remove": True}):
                status, _, body = self.owner.request(self.path, data, version=before)
                self.assertTrue(500 <= status < 600)
                self.assertNotIn(b"Edelweiss", body)
        finally:
            self.fixture.sql("ALTER TABLE hf.audit DROP CONSTRAINT reject_tenancy_event;")
        self.owner.refresh()
        self.assertEqual(self.owner.version, before)
        self.assertEqual(self.rows(), [{**LEASE, "id": lease_id}])


if __name__ == "__main__":
    unittest.main()
