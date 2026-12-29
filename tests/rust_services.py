from datetime import date, timedelta
import json
import unittest

import rust_access

SUPPLIER = dict(op="supplier", name="Linden Cleaning", category="cleaning",
                contact="Alex", email="desk@example.test", phone="+41 00 000 00 00")
CONTRACT = dict(op="contract", title="Stairwell cleaning", interval="weekly",
                cost="125.25", next="", renewal="", document_id=None)


class Services(unittest.TestCase):
    def setUp(self):
        self.case = rust_access.Access()
        self.case.setUpClass()
        self.case.setUp()
        self.owner = self.case.owner
        self.path = f"{self.owner.pid}/services"
        self.today = date.fromisoformat(self.state()["today"])
        self.supplier = self.save(SUPPLIER)
        self.contract = dict(CONTRACT, supplier_id=self.supplier,
                             next=self.day(-1), renewal=self.day(30))

    def day(self, offset):
        return (self.today + timedelta(days=offset)).isoformat()

    def state(self):
        return self.owner.api(self.path)

    def save(self, record):
        return self.owner.change("services", record)["id"]

    def test_due_window_edit_history_and_removal(self):
        cid = self.save(self.contract)
        self.assertEqual(self.state()["due"], [
            dict(contract_id=cid, kind="service", date=self.day(-1)),
            dict(contract_id=cid, kind="renewal", date=self.day(30)),
        ])
        visit = dict(op="complete", id=cid, date=self.day(0), note="Lobby cleaned")
        self.save(visit)
        self.owner.change("services", visit, status=400)
        self.owner.change("services", dict(visit, date=self.day(1)), status=400)
        result, = self.state()["contracts"]
        self.assertEqual(result["next"], self.day(6))
        self.assertEqual(result["cost"], "125.25")
        self.save(dict(SUPPLIER, id=self.supplier, name="Fir Tree Cleaning"))
        self.save(dict(self.contract, id=cid, cost="155", next=self.day(40), renewal=self.day(31)))
        view = self.state()
        self.assertEqual(view["contracts"][0]["visits"], [
            dict(date=self.day(0), scheduled=self.day(-1), supplier=SUPPLIER["name"],
                 cost="125.25", note=visit["note"])
        ])
        self.assertEqual(view["due"], [])
        remove = dict(op="remove_supplier", id=self.supplier)
        self.owner.change("services", remove, status=400)
        self.save(dict(op="remove_contract", id=cid))
        self.save(remove)
        self.assertFalse(self.state()["suppliers"])

    def test_monthly_service_and_once_only(self):
        cid = self.save(dict(self.contract, next="2024-01-31", interval="monthly"))
        self.save(dict(op="complete", id=cid, date="2024-01-31", note=""))
        self.assertEqual(self.state()["contracts"][0]["next"], "2024-02-29")
        self.save(dict(self.contract, id=cid, interval="monthly", next="2024-02-29", cost="135"))
        self.save(dict(op="complete", id=cid, date="2024-02-29", note=""))
        self.assertEqual(self.state()["contracts"][0]["next"], "2024-03-31")
        single = self.save(dict(self.contract, interval="once", renewal=""))
        self.save(dict(op="complete", id=single, date=self.day(-1), note="Inspection"))
        self.assertEqual(self.state()["contracts"][1]["next"], "")
        self.owner.change("services", dict(op="complete", id=single, date=self.day(0), note=""), status=400)

    def test_input_validation_and_version_checks(self):
        before = self.state()
        for field, bad in [("email", "a@example.test?bcc=b@example.test"),
                           ("phone", "not a number"), ("category", "invalid"),
                           ("name", ""), ("name", "Bad\nname")]:
            self.owner.change("services", {**SUPPLIER, "id": self.supplier, field: bad}, status=400)
        self.owner.change("services", SUPPLIER, status=400)
        for field, bad in [("title", " "), ("supplier_id", 0), ("cost", "-1"),
                           ("cost", "1.001"), ("next", "2026-02-31"), ("next", ""),
                           ("interval", "seldom"), ("renewal", "2026-06-31")]:
            self.owner.change("services", {**self.contract, field: bad}, status=400)
        self.owner.api(self.path, self.contract, version=self.owner.version-1, status=409)
        self.assertEqual(before, self.state())

    def test_owner_and_document_scope(self):
        did = self.owner.change("upload", upload=("Cleaning.txt", b"Sample service contract"))["id"]
        cid = self.save(dict(self.contract, document_id=did))
        self.assertEqual(self.state()["contracts"][0]["document_id"], did)
        self.assertNotIn(SUPPLIER["email"], json.dumps(self.owner.prop))
        for role in ["read", "limited", "review"]:
            client = self.case.client(role)
            client.api(self.path, status=403)
            client.api(self.path, self.contract, version=self.owner.version, status=403)
        other = rust_access.Access()
        other.setUpClass()
        other.setUp()
        other.owner.api(self.path, status=404)
        foreign = other.owner.change("upload", upload=("Foreign.txt", b"Unrelated document"))["id"]
        self.owner.change("services", dict(self.contract, document_id=foreign), status=400)
        self.owner.change(f"doc/{did}", {"remove": True})
        state = self.state()
        self.assertEqual(state["missing_documents"], [cid])
        self.assertIsNone(state["contracts"][0]["document_id"])
        self.assertNotIn("Cleaning.txt", json.dumps(state))
        self.save(dict(self.contract, id=cid, document_id=None))
        self.assertEqual(self.state()["missing_documents"], [])


if __name__ == "__main__":
    unittest.main()
