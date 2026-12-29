import csv
from datetime import date, timedelta
import io
import json
import unittest

import rust_access

PLAN = dict(opening="-1000.01", costs="1200.50", loss_pct="5.25",
            capex="7500", capex_month=2, fill_month=4)


class Forecast(unittest.TestCase):
    def setUp(self):
        self.fixture = rust_access.Access()
        self.fixture.setUpClass()
        self.fixture.setUp()
        self.owner = self.fixture.owner
        self.path = f"{self.owner.pid}/forecast"
        self.today = self.get()["today"]
        end = date.fromisoformat(self.today) + timedelta(days=40)
        self.lease = dict(unit="A-02", name="Example household", start=self.today,
                          end=end.isoformat(), email="", phone="")
        self.command = dict(today=self.today, input=dict(op="save", name="Courtyard", assumptions=PLAN))

    def get(self):
        return self.owner.api(self.path)

    def call(self, op, plan=PLAN, **kwargs):
        request = dict(today=self.today, input=dict(op=op, assumptions=plan))
        return self.owner.api(self.path, request, version=self.owner.version, **kwargs)

    def test_confirmed_rents_vacancy_and_shortfall(self):
        initial = self.get()
        self.assertEqual(initial["basis"]["rent_cents"], 0)
        self.assertEqual(len(initial["basis"]["excluded"]), 6)
        self.owner.change("tenancies", self.lease)
        vacant = dict(unit="D-01", level=3, position=1, asking="3450", vacant_since=self.today)
        self.owner.change("plan", {"units": [vacant]})
        state = self.get()
        self.assertNotIn(self.lease["name"], json.dumps(state))
        self.assertEqual(state["basis"]["rented"], {"A-02": 196000})
        self.assertEqual(state["basis"]["ending"], 1)
        self.assertEqual(state["basis"]["vacant"], {"D-01": 345000})
        self.assertEqual(state["initial"]["rows"][-1]["closing_cents"], 12 * 196000)
        rows = self.call("preview")["rows"]
        self.assertEqual(len(rows), 12)
        self.assertEqual(rows[0]["opening_cents"], -100001)
        self.assertEqual(rows[0]["loss_cents"], 10290)
        self.assertEqual(rows[0]["closing_cents"], -34341)
        self.assertEqual(rows[1]["net_cents"], -684340)
        self.assertEqual(rows[2]["letting_cents"], 0)
        self.assertEqual(rows[3]["letting_cents"], 345000)
        self.assertEqual(rows[3]["loss_cents"], 28403)
        self.assertEqual(sum(r["capex_cents"] for r in rows), 750000)
        self.assertEqual([r["opening_cents"] for r in rows[1:]], [r["closing_cents"] for r in rows[:-1]])
        exported = self.call("export", download=True).decode()
        records = list(csv.DictReader(io.StringIO(exported)))
        self.assertEqual(len(records), 12)
        self.assertEqual(records[0]["closing_chf"], "-343.41")
        self.assertEqual(records[3]["loss_chf"], "284.03")
        self.assertNotIn("A-02", exported)
        self.assertEqual(self.get(), state)

    def test_saved_plan_recalculates_and_only_owner_can_access(self):
        version = self.owner.version
        saved = self.owner.change("forecast", self.command)
        self.assertEqual(saved["version"], version + 1)
        self.assertNotIn("Courtyard", json.dumps(self.owner.prop))
        self.owner.api(self.path, self.command, version=version, status=409)
        self.owner.change("forecast", dict(self.command, today="2001-01-01"), status=409)
        self.owner.change("forecast", self.command, status=400)
        self.assertEqual(self.get()["plans"][0]["rows"][0]["rent_cents"], 0)
        self.owner.change("tenancies", self.lease)
        self.assertEqual(self.get()["plans"][0]["rows"][0]["rent_cents"], 196000)
        update = dict(self.command, input=dict(self.command["input"], id=saved["id"], name="Annex"))
        self.owner.change("forecast", update)
        plan, = self.get()["plans"]
        self.assertEqual(plan["plan"]["name"], "Annex")
        for actor in ["limited", "read", "review"]:
            client = self.fixture.client(actor)
            client.api(self.path, status=403)
            client.api(self.path, update, version=self.owner.version, status=403)
        self.owner.change("forecast", dict(today=self.today, input=dict(op="remove", id=saved["id"])))
        self.assertEqual(self.get()["plans"], [])

    def test_input_bounds_and_read_consistency(self):
        for patch in [dict(opening="2.123"), dict(costs="-1"), dict(loss_pct="100.01"),
                      dict(fill_month=13), dict(capex="-10"), dict(capex_month=0)]:
            self.call("preview", dict(PLAN, **patch), status=400)
        self.call("preview", dict(PLAN, junk=0), status=422)
        for op in ["export", "preview"]:
            self.owner.api(self.path, dict(today=self.today, input=dict(op=op, assumptions=PLAN)), status=409)
        self.assertEqual(self.get()["plans"], [])


if __name__ == "__main__":
    unittest.main()
