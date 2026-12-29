from datetime import date, timedelta
import json
import unittest
import rust_access

UNIT = dict(unit="P-01", level=5, position=1, rooms="3.5", area="80.25", asking="2950")
TODAY = date.today()
LEASE = dict(unit="P-01", name="Example Resident", start=(TODAY-timedelta(days=10)).isoformat(),
             end="", email="private@example.test", phone="")


class Plan(unittest.TestCase):
    def setUp(self):
        self.fixture = rust_access.Access()
        self.fixture.setUpClass()
        self.fixture.setUp()
        self.owner = self.fixture.owner
        self.path = f"{self.owner.pid}/plan"
        self.today = date.fromisoformat(self.owner.api(self.path)["today"])

    def plan(self, client=None):
        return {u["unit"]: u for u in (client or self.owner).api(self.path)["units"]}

    def test_unassigned_and_explicit_vacancy(self):
        before = self.plan()
        self.assertEqual(len(before),6)
        self.assertTrue(all(u["plan"] is None and u["status"] == "unknown" for u in before.values()))
        self.owner.change("plan", {"units":[dict(UNIT,vacant_since=self.today.isoformat())]})
        vacant = self.plan()["P-01"]
        self.assertEqual(vacant["status"], "vacant")
        self.assertEqual(vacant["plan"]["asking"], "2950.00")
        self.assertEqual(len(self.owner.prop["rows"]),6)
        future = dict(LEASE,start=(self.today+timedelta(days=1)).isoformat())
        self.owner.change("tenancies",future)
        self.assertEqual(self.plan()["P-01"]["next"]["name"],LEASE["name"])
        self.assertEqual(self.plan()["P-01"]["status"],"vacant")
        self.owner.change("plan",{"remove":["P-01"]},status=400)

    def test_lease_cancels_vacancy_and_remains_private(self):
        self.owner.change("plan", {"units":[dict(UNIT,vacant_since=LEASE["start"])]})
        created = self.owner.change("tenancies", LEASE)
        self.assertEqual(self.plan()["P-01"]["status"], "rented")
        self.assertEqual(self.plan()["P-01"]["plan"]["vacant_since"], "")
        self.owner.change("plan", {"units":[dict(UNIT,vacant_since=self.today.isoformat())]},status=400)
        self.assertEqual(self.plan(self.fixture.client("review"))["P-01"]["current"]["name"], LEASE["name"])
        anonymised = self.plan(self.fixture.client("read"))
        self.assertEqual(anonymised["P-01"]["status"], "rented")
        self.assertIsNone(anonymised["P-01"]["current"])
        self.assertNotIn(LEASE["name"], json.dumps(anonymised))
        self.assertNotIn(LEASE["email"],json.dumps(self.plan()))
        self.assertNotIn(LEASE["name"], json.dumps(self.owner.prop))
        self.owner.change("tenancies",dict(LEASE,id=created["id"],end=(self.today-timedelta(days=1)).isoformat()))
        self.assertEqual(self.plan()["P-01"]["status"],"unknown")
        self.owner.change("plan", {"units":[dict(UNIT,vacant_since=self.today.isoformat())]})
        self.owner.change("plan", {"remove":["P-01"]})
        self.assertNotIn("P-01", self.plan())

    def test_conflicts_are_atomic(self):
        second = dict(UNIT,unit="B-01",position=2)
        self.owner.change("plan",{"units":[UNIT,second]})
        before=self.plan()
        for patch in [dict(unit="A-01"),dict(unit=""),dict(unit="=SUM"),dict(level=300),dict(position=0),
                      dict(area="0"), dict(rooms="0.0001"),dict(asking="-1"),dict(vacant_since="2027-02-29"),
                      dict(vacant_since=(self.today+timedelta(days=1)).isoformat())]:
            self.owner.change("plan",{"units":[{**UNIT,**patch}]},status=400)
        self.assertEqual(before,self.plan())
        revision=self.owner.version
        self.owner.change("plan",{"units":[dict(UNIT,position=2),dict(second,position=1)]})
        self.assertEqual(self.plan()["P-01"]["plan"]["position"],2)
        self.owner.api(self.path,{"remove":["P-01"]},version=revision,status=409)
        self.owner.change("plan",{"remove":["B-01"]})
        self.assertIsNone(self.plan()["B-01"]["plan"])

    def test_scope_and_revocation(self):
        for name in ["review","read","limited"]:
            self.fixture.client(name).api(self.path,{"units":[UNIT]},version=self.owner.version,status=403)
        self.fixture.client("limited").api(self.path,status=403)
        viewer=self.fixture.client("review")
        viewer.api(self.path)
        self.fixture.sql("DELETE FROM hf.property_access WHERE tenant=:'tenant' AND subject='review';")
        viewer.api(self.path,status=404)
        peer = rust_access.Access()
        peer.setUpClass()
        peer.setUp()
        peer.owner.api(self.path,status=404)

if __name__ == "__main__":
    unittest.main()
