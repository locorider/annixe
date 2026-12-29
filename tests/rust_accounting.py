from datetime import date, timedelta
import json
import unittest

from rust_access import Access
from rust_services import CONTRACT, SUPPLIER

DAY = "2024-02-29"
POST = dict(op="post", day=DAY, reference="A-42", description="Staircase cleaning",
            debit="6000", credit="1020", amount="125.43")
BANANA = ("Date\tDoc\tDescription\tAccountDebit\tAccountCredit\tAmount\n"
          "2024-02-29\tT-02\tEnergy\t6000\t2000\t0.03\n")
COLUMNS = ["Datum", "Beleg", "Text", "Soll", "Haben", "Betrag"]
CODES = {"1020": "81", "1100": "82", "2000": "83", "3200": "84", "6000": "85"}


class Accounting(unittest.TestCase):
    def setUp(self):
        self.case = Access()
        self.case.setUpClass()
        self.case.setUp()
        self.db = self.case.owner
        self.path = f"{self.db.pid}/accounting"

    def view(self):
        return self.db.api(self.path)

    def change(self, data, status=200):
        return self.db.change("accounting", data, status=status)

    def preview(self, fmt, text, status=200):
        return self.db.api(self.path, dict(op="preview", format=fmt, text=text),
                           version=self.db.version, status=status)

    def export(self, fmt, status=200):
        return self.db.api(self.path, {"op": "export", "format": fmt, "from": DAY, "through": DAY},
                           version=self.db.version, download=status == 200, status=status)

    def test_double_entry_void_reversal_and_period_lock(self):
        charge = dict(kind="charge", unit="A-02", date=DAY, reference="rent", amount="2345.67")
        cid = self.db.change("finance", charge)["id"]
        pay = dict(kind="payment", charge_id=cid, date=DAY, amount="123.45", reference="001")
        self.db.change("finance", pay)
        tomorrow = (date.fromisoformat(self.view()["today"]) + timedelta(days=1)).isoformat()
        self.db.change("finance", dict(charge, date=tomorrow, reference="Future"))
        expense = self.db.change("finance", dict(charge, kind="expense", reference="expense"))["id"]
        self.assertEqual(self.view()["result_cents"], 0)
        self.db.change("finance", dict(kind="void", id=expense, reason="Wrong service"))
        posted = self.change(POST)["id"]
        statement = self.view()
        self.assertEqual(statement["result_cents"], 234567 - 12543)
        self.assertEqual(len(statement["ledger"]), 2)
        balances = {b["account"]: b["balance_cents"] for b in statement["balances"]}
        self.assertEqual(balances["1100"], 234567 - 12345)
        self.assertEqual(sum(balances.values()), 0)
        self.change(dict(op="close", through=DAY))
        self.change(dict(op="close", through="2023-01-01"), 400)
        self.change(dict(op="close", through=tomorrow), 400)
        self.db.change("finance", dict(charge, reference="backdated"), status=400)
        payment_id = int(self.view()["ledger"][1]["reference"][4:])
        self.db.change("finance", dict(kind="void", id=payment_id, reason="Undo"), status=400)
        self.change(dict(POST, reference="new"), 400)
        self.preview("banana", BANANA, 400)
        reverse = dict(op="reverse", id=posted, day=DAY, reason="Billed twice")
        self.change(reverse, 400)
        rev = self.change(dict(reverse, day="2024-03-01"))["id"]
        self.change(dict(reverse, day="2024-03-01"), 400)
        self.change(dict(reverse, day="2024-03-01", id=rev), 400)
        self.assertEqual(self.view()["result_cents"], 234567)
        self.assertEqual(len(json.loads(self.export("sap"))), 3)

    def test_import_requires_exact_preview_same_owner_and_revision(self):
        self.case.sql("INSERT INTO hf.members VALUES (:'tenant','other-owner','owner')")
        preview = self.preview("banana", BANANA)
        self.assertEqual(preview["totals"]["result_cents"], -3)
        self.assertEqual(self.view()["rows"], [])
        cmd = dict(op="import", text=BANANA, format="banana", ticket=preview["ticket"])
        self.case.client("other-owner").api(self.path, cmd, version=self.db.version, status=409)
        self.change(dict(cmd, text=BANANA.replace("0.03", "0.07")), 409)
        self.change(dict(cmd, ticket="0f"), 409)
        self.change(POST)
        self.change(cmd, 409)
        cmd["ticket"] = self.preview("banana", BANANA)["ticket"]
        self.change(cmd)
        self.preview("banana", BANANA, 400)
        self.assertEqual(self.view()["expense_cents"], 12546)
        self.assertEqual(self.view()["rows"][1]["source"], "banana")
        self.assertEqual(self.db.api(f"{self.db.pid}/finance")["ledger"], [])
        self.assertNotIn("Energy", json.dumps(self.db.prop))
        self.assertNotIn("Energy", self.case.sql("SELECT action FROM hf.audit WHERE tenant=:'tenant'"))

    def test_all_exchange_directions(self):
        self.change(dict(POST, description='Tür "A"; Küche'))
        for fmt in ("banana", "sap", "bexio", "cashctrl", "psipenta", "proalpha", "abacus", "csv"):
            with self.subTest(fmt=fmt):
                mapping = dict(accounts=CODES, chf_id=9)
                if fmt in ("psipenta", "proalpha", "abacus", "csv"):
                    mapping.update(columns=COLUMNS, delimiter=";")
                if fmt not in ("banana", "sap"):
                    self.export(fmt, status=400)
                self.change(dict(op="map", format=fmt, mapping=mapping))
                body = self.export(fmt).decode()
                self.assertIn("125.43", body)
                if "columns" in mapping:
                    self.assertTrue(body.startswith(";".join(COLUMNS)))
                    self.preview(fmt, body.replace("A-42", "Z").replace("125.43", '12"5.43'), 400)
                    self.preview(fmt, body.replace("A-42", "=SUM(A)"), 400)
                    self.preview(fmt, body.replace("A-42", "Z").replace("85;", "99;"), 400)
                text = body.replace("A-42", "R-" + fmt)
                preview = self.preview(fmt, text)
                original = next(p for p in preview["rows"] if p["reference"] == "R-" + fmt)
                self.assertEqual((original["debit"], original["credit"], original["amount_cents"]),
                                 ("6000", "1020", 12543))
                self.assertEqual(original["description"], 'Tür "A"; Küche')
        self.change(dict(op="import", text=text, format=fmt, ticket=preview["ticket"]))
        self.assertEqual(self.view()["result_cents"], -25086)

    def test_completed_visit_requires_reviewed_invoice_and_variance_reason(self):
        supplier = self.db.change("services", SUPPLIER)["id"]
        contract = self.db.change("services", dict(CONTRACT, supplier_id=supplier, next=DAY))["id"]
        self.db.change("services", dict(op="complete", id=contract, date=DAY, note="Completed"))
        doc = self.db.change("upload", upload=("invoice.txt", b"Invoice for cleaning CHF 125.43"))["id"]
        invoice = dict(document_id=doc, contract_id=contract, scheduled=DAY, reason="")
        row = dict(POST, credit="2000", invoice=invoice)
        self.change(row, 400)
        self.db.change(f"doc/{doc}", dict(category="Invoice", unit="", rent="", date=DAY))
        self.change(row, 400)
        invoice["reason"] = "Extra floor"
        self.change(dict(row, invoice=dict(invoice, contract_id=0)), 400)
        self.change(row)
        self.assertEqual(self.view()["rows"][0]["invoice"]["expected_cents"], 12525)
        self.change(dict(row, reference="Duplicate invoice"), 400)

    def test_deny_foreign_access_and_unsafe_input(self):
        for actor in ["read", "limited", "review"]:
            client = self.case.client(actor)
            client.api(self.path, status=403)
            client.api(self.path, POST, version=1, status=403)
        other = Access()
        other.setUpClass()
        other.setUp()
        other.owner.api(self.path, status=404)
        for patch in [dict(credit="6000"), dict(amount="0"), dict(reference="ANX-4"),
                      dict(description="+formula"), dict(debit="9109"), dict(amount="1.001")]:
            self.change({**POST, **patch}, 400)
        bad = dict(accounts={**CODES, "1020": "82"}, columns=COLUMNS, delimiter=";")
        self.change(dict(op="map", format="psipenta", mapping=bad), 400)
        self.preview("banana", BANANA + BANANA.splitlines()[1], 400)
        self.assertEqual(self.view()["rows"], [])


if __name__ == "__main__":
    unittest.main()
