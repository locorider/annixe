import json
from datetime import date, timedelta
import unittest
from uuid import uuid4

import rust_access
import rust_api


class Finance(unittest.TestCase):
    def setUp(self):
        self.fixture = rust_access.Access()
        self.fixture.setUpClass()
        self.fixture.setUp()
        self.owner = self.fixture.owner
        self.pid = self.owner.pid
        self.path = f"{self.pid}/finance"
        self.today = self.statement()["today"]
        self.charge = dict(kind="charge", reference="Bluebird rent", amount="1960.02",
                           date=self.day(-12), unit="A-02")

    def day(self, delta):
        return (date.fromisoformat(self.today) + timedelta(days=delta)).isoformat()

    def statement(self):
        response = self.owner.api(self.path)
        self.assertEqual(response["version"], self.owner.version)
        return response

    def post(self, data, status=200):
        result = self.owner.change("finance", data, status=status)
        if status == 200:
            self.assertEqual(result["version"], self.owner.version)
            return result["id"]

    def test_partial_payments_are_allocated_to_one_charge(self):
        self.assertEqual(self.statement()["ledger"], [])
        first = self.post(self.charge)
        self.post(dict(self.charge, date=self.today, amount="19.12", reference="Second"))
        self.post(dict(self.charge, date=self.day(1), reference="Future"))
        payment = dict(kind="payment", reference="Transfer 1", date=self.day(-1),
                       amount="1960.01", charge_id=first)
        pid = self.post(payment)
        self.post(dict(payment, amount="0.02", reference="Too much"), 400)
        self.post(dict(payment, amount="0.01", reference=" transfer 1 "), 400)
        current = self.statement()
        self.assertIsNone(current["yield_pct"])
        self.assertEqual(current["overdue_cents"], 1)
        self.assertEqual(current["outstanding_cents"], 1913)
        self.assertEqual(current["received_cents"], 196001)
        self.assertEqual(current["ledger"][-1]["unit"], "A-02")
        self.post(dict(kind="void", id=first, reason="Unmatched"), 400)
        self.post(dict(kind="void", id=pid, reason="Wrong charge"))
        self.assertEqual(self.statement()["overdue_cents"], 196002)
        self.post(dict(kind="void", id=first, reason="Superseded"))
        after = self.statement()
        self.assertEqual(after["ledger"][0]["void_reason"], "Superseded")
        self.assertEqual(after["received_cents"], 0)
        self.assertEqual(after["overdue_cents"], 0)
        self.post(payment, 404)

    def test_cash_yield_and_renovations_remain_separate(self):
        value = dict(kind="valuation", date=self.today, reference="Valuation letter", amount="500000")
        self.post(value)
        self.assertIsNone(self.statement()["yield_pct"])
        self.post(dict(kind="expense", unit="", date=self.today, amount="3000.00", reference="Lift"))
        charge = self.post(dict(self.charge, amount="2750"))
        self.post(dict(kind="payment", date=self.today, amount="2750", reference="Rent", charge_id=charge))
        current = self.statement()
        self.assertEqual(current["expenses_cents"], 300000)
        self.assertEqual(current["net_cents"], -25000)
        self.assertEqual(current["yield_pct"], "-0.05")
        self.assertEqual(current["ledger"][1]["remaining_cents"], 0)
        scenario = dict(kind="scenario", title="Heating", budget="10000", months=2,
                        lost_rent="500", added_rent="0", savings="400", extra_cost="100")
        sid = self.post(scenario)
        self.assertEqual(self.statement()["scenarios"][0]["payback_months"], 39)
        self.post(dict(scenario, id=sid, savings="100"))
        revised = self.statement()
        self.assertEqual(len(revised["scenarios"]), 1)
        self.assertIsNone(revised["scenarios"][0]["payback_months"])
        self.assertEqual(revised["scenarios"][0]["five_year_cents"], -1100000)
        self.post(dict(kind="remove_scenario", id=sid))
        self.assertEqual({**self.statement(), "version": current["version"]}, current)
        self.post(dict(scenario, months=61), 400)

    def test_unit_validation_and_existing_balance_after_roll_replacement(self):
        for invalid in ({"amount": "0"}, {"amount": "-145"}, {"amount": "0.001"},
                        {"amount": "1e4"}, {"amount": "100000000"}, {"reference": "  "},
                        {"unit": ""}, {"unit": "unknown"}, {"date": "2029-02-29"}):
            self.post({**self.charge, **invalid}, 400)
        self.post({**self.charge, "id": 1}, 422)
        self.post(dict(self.charge, kind="expense", date=self.day(1)), 400)
        charge = self.post(self.charge)
        self.owner.change("roll", {"roll": rust_api.ROLL.splitlines()[0] + "\nZ-01,1200,no,no"})
        self.assertEqual(self.statement()["units"], ["Z-01"])
        payment = dict(kind="payment", date=self.today, reference="Final payment",
                       amount="1960.02", charge_id=charge)
        self.post(dict(payment, unit="Z-01"), 422)
        self.post(dict(payment, date=self.day(1)), 400)
        self.post(payment)
        self.assertEqual(self.statement()["overdue_cents"], 0)

    def test_physical_inventory_and_asking_rent_do_not_create_debt(self):
        self.owner.change("plan", {"units": [dict(unit="D-01", level=3, position=1,
                                                  vacant_since=self.day(-1), asking="3450")]})
        before = self.statement()
        self.assertIn("D-01", before["units"])
        self.assertEqual(before["ledger"], [])
        self.assertEqual(before["outstanding_cents"], 0)
        self.post(dict(kind="expense", date=self.today, amount="75.25", unit="D-01",
                       reference="Vacant unit cleaning"))
        after = self.statement()
        self.assertEqual(after["net_cents"], -7525)
        self.assertEqual(after["ledger"][0]["unit"], "D-01")
        self.assertEqual(after["overdue_cents"], 0)

    def test_owner_only_and_reference_privacy(self):
        start = self.owner.version
        charge = self.post(self.charge)
        self.owner.api(self.path, self.charge, version=start, status=409)
        for actor in ("read", "limited", "review"):
            client = self.fixture.client(actor)
            client.api(self.path, status=403)
            client.api(self.path, self.charge, version=self.owner.version, status=403)
        other_org = str(uuid4())
        self.fixture.sql("INSERT INTO hf.members VALUES (:'other', 'office', 'owner');", other=other_org)
        other = self.fixture.client("office", other_org)
        other.api(self.path, status=404)
        other.api(self.path, self.charge, version=self.owner.version, status=404)
        extra = self.owner.api("properties", rust_access.BUILDING)["id"]
        self.owner.api(f"{extra}/finance", dict(kind="payment", charge_id=charge, date=self.today,
                       reference="Transfer", amount="1"), version=1, status=404)
        shared = [json.dumps(self.owner.prop).encode(),
                  self.fixture.sql("SELECT action FROM hf.audit WHERE tenant=:'tenant';").encode(),
                  (self.fixture.fixtures / "server.log").read_bytes(),
                  bytes.fromhex(self.fixture.sql(
                      "SELECT encode(data,'hex') FROM hf.registers WHERE tenant=:'tenant' AND property_id=:'pid';",
                      pid=self.pid))]
        for kind in ("record", "report", "roll"):
            shared.append(self.owner.api(f"{self.pid}/export/{kind}", download=True))
        for result in shared:
            self.assertNotIn(b"Bluebird rent", result)
        self.assertEqual(self.statement()["ledger"][0]["reference"], "Bluebird rent")

    def test_audit_failure_rolls_back_the_ledger(self):
        before = self.owner.version
        self.fixture.sql("""
            ALTER TABLE hf.audit ADD CONSTRAINT reject_finance_event
            CHECK (tenant <> :'tenant' OR action NOT IN ('Added rent charge','Viewed finances')) NOT VALID;
        """)
        try:
            for data in (self.charge, None):
                status, _, body = self.owner.request(self.path, data, version=before)
                self.assertTrue(500 <= status < 600)
                self.assertNotIn(b"ledger", body)
        finally:
            self.fixture.sql("ALTER TABLE hf.audit DROP CONSTRAINT reject_finance_event;")
        self.assertEqual(self.statement()["ledger"], [])


if __name__ == "__main__":
    unittest.main()
