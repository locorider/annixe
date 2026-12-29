import json
import unittest
from uuid import UUID, uuid4

import rust_access


class AuditTrail(unittest.TestCase):
    def setUp(self):
        self.fixture = rust_access.Access()
        self.fixture.setUpClass()
        self.fixture.setUp()
        self.owner = self.fixture.owner
        self.path = f"{self.owner.pid}/audit"

    def test_owner_scope_and_revocation(self):
        for actor in ("read", "review", "limited"):
            for suffix in ("", "?export=true"):
                self.fixture.client(actor).api(self.path + suffix, status=403)
        other = rust_access.Access()
        other.setUpClass()
        other.setUp()
        other.owner.api(self.path, status=404)
        other.owner.api(self.path + "?export=true", status=404)
        self.owner.api(self.path)
        self.fixture.sql("UPDATE hf.members SET role='viewer' WHERE tenant=:'tenant' AND subject='office';")
        self.owner.api(self.path, status=403)

    def test_pseudonyms_versions_and_request(self):
        self.fixture.client("review").api(f"{self.owner.pid}/plan")
        page = self.owner.api(self.path)
        events = page["events"]
        self.assertEqual([e["action"] for e in events], [
            "Viewed building plan", "Opened portfolio", "Created property"
        ])
        self.assertEqual(events[1]["actor_id"], events[2]["actor_id"])
        self.assertNotEqual(events[0]["actor_id"], events[1]["actor_id"])
        for event in events:
            self.assertEqual(event["version"], 1)
            self.assertTrue(event["at"].endswith("Z"))
            for key in ("event_id", "request_id", "actor_id"):
                UUID(event[key])
        for value in ["office", "Cedar Square", "Amber Estates", "Canopy Management", self.fixture.tenant]:
            self.assertNotIn(value, json.dumps(page))
        actor = events[0]["actor_id"]
        self.assertEqual(self.owner.api(f"{self.path}?actor={actor}")["events"], [events[0]])
        self.assertFalse(self.owner.api(f"{self.path}?actor={uuid4()}")["events"])
        self.assertEqual(self.owner.api(self.path + "?changed=true")["events"], [events[2]])
        reads = self.owner.api(self.path + "?changed=false")
        self.assertTrue(all(not e["changed"] for e in reads["events"]))
        self.assertEqual(reads["events"][0]["action"], "Viewed audit events")
        self.owner.refresh()
        self.assertEqual(self.owner.version, 1)
        self.assertEqual(len(self.owner.prop["events"]), 1)

    def test_cursor_snapshot_and_export(self):
        self.owner.change("tasks", rust_access.TASK)
        first = self.owner.api(self.path + "?limit=2")
        self.owner.api("properties", rust_access.BUILDING)
        self.owner.change("tasks", {**rust_access.TASK, "title": "Another task"})
        cursor = first["next_before"]
        self.assertEqual(cursor, first["events"][-1]["seq"])
        through = first["through"]
        self.assertEqual(through, first["events"][0]["seq"])
        second = self.owner.api(f"{self.path}?before={cursor}&through={through}")
        self.assertIsNone(second["next_before"])
        exported = json.loads(self.owner.api(f"{self.path}?through={through}&export=true", download=True))
        self.assertEqual(exported["property_id"], self.owner.pid)
        self.assertIsNone(exported["next_before"])
        self.assertEqual(exported["events"], first["events"] + second["events"])
        self.assertNotIn(rust_access.TASK["title"], json.dumps(exported))
        latest = self.owner.api(self.path)["events"]
        self.assertEqual(latest[0]["action"], "Exported audit events")
        self.assertEqual(sum(e["action"] == "Created property" for e in latest), 1)
        self.assertEqual([int(e["seq"]) for e in latest], sorted({int(e["seq"]) for e in latest}, reverse=True))
        self.assertEqual(self.owner.api(f"{self.path}?through=0")["events"], [])

    def test_redaction_and_limits(self):
        self.fixture.sql("""
            INSERT INTO hf.audit(tenant, actor, request_id, property_id, action, changed)
            SELECT :'tenant', 'internal-subject', gen_random_uuid(), :'pid', 'private-action', true
            FROM generate_series(1,501);
        """, pid=self.owner.pid)
        exported = json.loads(self.owner.api(self.path + "?export=true", download=True))
        self.assertEqual(len(exported["events"]), 500)
        self.assertEqual(exported["events"][-1]["seq"], exported["next_before"])
        self.assertTrue(all(e["action"] == "Changed record" for e in exported["events"]))
        self.assertNotIn("internal-subject", json.dumps(exported))
        for bad in ("limit=101", "limit=0", "limit=-1", "export=true&limit=501", "before=0",
                    "through=-1", "changed=maybe", "actor=not-a-uuid", "tenant=1", "actor_id=anything"):
            status, _, _ = self.owner.request(f"{self.path}?{bad}")
            self.assertEqual(status, 400, bad)


if __name__ == "__main__":
    unittest.main()
