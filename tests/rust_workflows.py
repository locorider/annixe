"""Run against the isolated database started by scripts/dev.sh test."""

import copy
from datetime import date, timedelta
import importlib.util
from pathlib import Path
import unittest

import rust_access
from rust_building import UNIT

spec = importlib.util.spec_from_file_location("runner", Path(__file__).resolve().parents[1] / "scripts/daily.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
TASK = dict(type="task", title="Review the unit", assignee="Operations", due=7)
BRIEF = dict(type="brief")
RECIPE = dict(name="Occupancy review", rule="unknown", scope="all", daily=False, days=0, steps=[TASK, BRIEF])


class Workflows(unittest.TestCase):
    def setUp(self):
        self.case = rust_access.Access()
        self.case.setUpClass()
        self.case.setUp()
        self.owner = self.case.owner
        self.path = f"{self.owner.pid}/workflows"

    def index(self):
        return self.owner.api(self.path)

    def preview(self, recipe=RECIPE):
        return self.owner.api(self.path, dict(op="preview", recipe=recipe),version=self.owner.version)

    def run_once(self, recipe=RECIPE):
        review = self.preview(recipe)
        self.assertEqual(review["run"]["created"],len(review["tasks"]))
        return self.owner.change("workflows", dict(op="run", recipe=recipe, ticket=review["ticket"]))["run"]

    def check(self, expected, status=200, **kwargs):
        return self.owner.api(self.path, dict(op="test", expected_units=expected, **kwargs),
                              version=self.owner.version, status=status)

    def test_checks_exact_set_counts_and_no_writes(self):
        saved = self.owner.change("workflows", dict(op="save", recipe=dict(RECIPE, daily=True)))["id"]
        before = self.index()
        version = self.owner.version
        units = sorted(row["unit"] for row in self.owner.prop["rows"])
        result = self.check(units[::-1], id=saved, expected_created=6, expected_skipped=0)
        self.assertTrue(result["passed"])
        self.assertEqual(result["run"]["units"], units)
        self.assertEqual(result["run"]["brief"], self.preview()["run"]["brief"])
        self.assertNotIn("ticket", result)
        self.assertNotIn("id", result["run"])
        self.assertIsNone(result["payload"])
        self.assertEqual(result["tasks"][0]["due"],
                         (date.fromisoformat(before["today"]) + timedelta(days=7)).isoformat())
        failed = self.check(["D-01", *units[1:]], recipe=RECIPE)
        self.assertFalse(failed["passed"])
        self.assertEqual(failed["missing"], ["D-01"])
        self.assertEqual(failed["unexpected"], ["A-01"])
        self.assertFalse(self.check(units, recipe=RECIPE, expected_created=5)["passed"])
        self.assertFalse(self.check(units, recipe=RECIPE, expected_skipped=1)["passed"])
        self.assertTrue(self.check([], recipe=dict(RECIPE, rule="lease_end"))["passed"])
        self.owner.refresh()
        self.assertEqual(self.owner.version, version)
        self.assertEqual(self.owner.prop["tasks"], [])
        self.assertEqual(self.index(), before)
        events = self.case.sql("""
            SELECT DISTINCT action FROM hf.audit WHERE tenant=:'tenant'
            AND action LIKE 'Workflow test %' AND NOT changed ORDER BY action
        """)
        self.assertEqual(events.splitlines(), ["Workflow test failed", "Workflow test passed"])
        self.run_once()
        after = self.index()
        result = self.check(units, id=saved, expected_created=0, expected_skipped=6)
        self.assertTrue(result["passed"])
        self.assertEqual(result["tasks"], [])
        self.assertEqual(self.index(), after)

    def test_date_boundaries_and_expectation_validation(self):
        today = self.index()["today"]
        day = date.fromisoformat(today)
        yesterday = (day - timedelta(days=1)).isoformat()
        self.owner.change("plan", {"units": [dict(UNIT, vacant_since=today)]})
        vacant = dict(RECIPE, rule="vacancy")
        self.assertTrue(self.check([], as_of=yesterday, recipe=vacant)["passed"])
        self.assertTrue(self.check(["P-01"], as_of=today, recipe=vacant)["passed"])
        self.owner.change("tenancies", dict(unit="B-01", name="Sample household", email="", phone="",
                                            start=today, end=(day + timedelta(days=15)).isoformat()))
        ending = dict(RECIPE, rule="lease_end", days=5)
        self.assertTrue(self.check([], recipe=ending)["passed"])
        future = (day + timedelta(days=10)).isoformat()
        result = self.check(["b-01"], as_of=future, recipe=ending)
        self.assertTrue(result["passed"])
        self.assertEqual(result["tasks"][0]["due"], (day + timedelta(days=17)).isoformat())
        for bad in (dict(recipe=RECIPE, as_of="2027-02-30"), dict(recipe=RECIPE, as_of="9999-12-31"),
                    dict(recipe=RECIPE, id=1), {}, dict(recipe=RECIPE, expected_created=201)):
            self.check([], status=400, **bad)
        self.check(["A-01","a-01"], recipe=RECIPE, status=400)
        self.check([], id=1, status=404)
        command = dict(op="test", expected_units=[], recipe=RECIPE)
        self.owner.api(self.path, command, version=self.owner.version-1, status=409)
        for actor in ("read", "review", "limited"):
            self.case.client(actor).api(self.path, command, version=self.owner.version, status=403)

    def test_confirmed_vacancy_is_separate(self):
        self.owner.change("plan", {"units":[dict(UNIT, vacant_since=self.index()["today"])]})
        item = dict(RECIPE, rule="vacancy")
        preview = self.preview(item)
        self.assertEqual(preview["run"]["units"],["P-01"])
        self.assertEqual(len(self.preview()["run"]["units"]),6)
        self.assertIsNone(preview["payload"])
        self.assertEqual(self.index()["runs"],[])
        self.assertEqual(self.owner.prop["tasks"],[])
        self.assertEqual(self.run_once(item)["created"],1)
        self.assertEqual(self.owner.prop["tasks"][0]["unit"],"P-01")
        again = self.run_once(item)
        self.assertEqual((again["created"],again["skipped"]),(0,1))
        self.assertEqual(len(self.owner.prop["tasks"]),1)

    def test_empty_and_missing(self):
        self.assertEqual(self.run_once(dict(RECIPE,rule="lease_end",days=60))["status"],"empty")
        self.assertEqual(len(self.preview(dict(RECIPE,rule="missing"))["run"]["units"]),6)
        self.assertEqual(self.owner.prop["tasks"],[])
        self.assertEqual(self.index()["runs"][0]["created"],0)

    def test_daily_runner_and_delete(self):
        item = dict(RECIPE,daily=True)
        ident = self.owner.change("workflows",dict(op="save",recipe=item))["id"]
        for _ in range(2):
            runner.check(str(self.owner.pid),self.owner.server[1],self.owner.token)
        self.owner.refresh()
        self.assertEqual(len(self.owner.prop["tasks"]),6)
        self.assertEqual(len(self.index()["runs"]),1)
        self.owner.change("workflows",dict(op="daily",id=ident),status=400)
        self.owner.change("workflows",dict(op="remove",id=ident))
        self.assertEqual(len(self.index()["runs"]),1)
        self.assertFalse(self.index()["saved"])

    def test_role_and_conflicts(self):
        for actor in ("read","review","limited"):
            client = self.case.client(actor)
            client.api(self.path,status=403)
            client.api(self.path,dict(op="save",recipe=RECIPE),version=self.owner.version,status=403)
        ticket = self.preview()["ticket"]
        item = copy.deepcopy(RECIPE)
        item["steps"][0]["title"]="Changed"
        self.owner.change("workflows",dict(op="run",ticket=ticket,recipe=item),status=409)
        self.owner.change("workflows",dict(op="save",recipe=RECIPE))
        self.owner.change("workflows",dict(op="run",ticket=ticket,recipe=RECIPE),status=409)
        self.assertEqual(self.owner.prop["tasks"],[])

    def test_invalid_recipes(self):
        for patch in [dict(steps=[]),dict(steps=[BRIEF,BRIEF]),dict(rule="unrecognised"),
                      dict(steps=[dict(TASK,due=366)]),dict(scope="any"),
                      dict(daily=True,steps=[{"type":"webhook","connector":"desk"}])]:
            self.owner.change("workflows", dict(op="save",recipe=dict(RECIPE,**patch)),status=400)
        self.assertFalse(self.index()["saved"])


if __name__ == "__main__":
    unittest.main()
