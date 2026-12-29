import csv
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import io
import json
import os
from pathlib import Path
import subprocess
import sys
from threading import Barrier
import unittest
from urllib.parse import urlsplit
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / "samples"
ROLL = (SAMPLES / "rent-roll.csv").read_text(encoding="utf-8")
TENANT = "10000000-0000-4000-8000-000000000001"


class OwnerReview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.origin = os.environ["HOUSEFILE_ORIGIN"]
        endpoint = urlsplit(cls.origin)
        if endpoint.scheme != "http" or endpoint.hostname not in {"127.0.0.1", "::1", "localhost"}:
            raise ValueError("The test server must use HTTP on a loopback address.")
        cls.server = (endpoint.hostname, endpoint.port)
        cls.token = subprocess.check_output([
            sys.executable, ROOT / "scripts/dev-token.py",
            Path(os.environ["HF_FIXTURES"]) / "signing.pem", TENANT, "owner-a",
        ], text=True).strip()

    def request(self, path, data=None, *, version=None, upload=None):
        headers = {
            "Authorization": "Bearer " + self.token,
            "X-Housefile": "1",
            "Origin": self.origin,
        }
        if version is not None:
            headers["If-Match"] = str(version)
        body = None
        if upload is not None:
            name, contents = upload
            boundary = uuid4().hex
            headers["Content-Type"] = "multipart/form-data; boundary=" + boundary
            body = (
                f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
                'Content-Type: text/plain\r\n\r\n'
            ).encode() + contents + f"\r\n--{boundary}--\r\n".encode()
        elif data is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(data).encode()
        connection = HTTPConnection(*self.server, timeout=10)
        try:
            connection.request("GET" if body is None else "POST", "/api/" + path, body, headers)
            response = connection.getresponse()
            return response.status, response.getheader("Content-Disposition", ""), response.read()
        finally:
            connection.close()

    def api(self, path, data=None, *, status=200, download=False, **kwargs):
        code, disposition, body = self.request(path, data, **kwargs)
        self.assertEqual(code, status, f"{path} returned HTTP {code}")
        if download:
            self.assertIn("attachment", disposition)
            return body
        return json.loads(body) if body else None

    def setUp(self):
        self.pid = self.api("properties", {
            "name": "Lindengasse 14", "owner": "Birch Family Office",
            "city": "Zürich", "manager": "Limmat Verwaltung", "roll": ROLL,
        })["id"]
        self.refresh()

    def refresh(self):
        state = self.api(f"state?property_id={self.pid}")
        self.assertEqual(state["settings"]["mode"], "offline")
        self.prop = next(p for p in state["properties"] if p["id"] == self.pid)
        self.version = self.prop["version"]

    def row(self, unit):
        return next(row for row in self.prop["rows"] if row["unit"] == unit)

    def change(self, path, data=None, *, status=200, **kwargs):
        before = self.version
        result = self.api(f"{self.pid}/{path}", data, version=before, status=status, **kwargs)
        self.refresh()
        self.assertEqual(self.version, before + (1 if status == 200 else 0))
        return result

    def test_review_and_remove_evidence(self):
        self.assertEqual(len(self.prop["rows"]), 6)
        before = self.prop["rows"]
        self.change("roll", {"roll": ROLL + "\nA-01,1234,no,no\n"}, status=400)
        self.assertEqual(self.prop["rows"], before)
        self.change("baseline", {})
        self.assertEqual(self.prop["changes"], [])

        name = "C-02-adjustment.txt"
        contents = (SAMPLES / name).read_bytes()
        did = self.change("upload", upload=(name, contents))["id"]
        self.change("upload", upload=("duplicate.txt", contents), status=400)
        self.assertEqual(len(self.prop["docs"]), 1)
        document = self.prop["docs"][0]
        self.assertFalse(document["reviewed"])
        self.assertEqual(document["category"], "Rent adjustment")
        self.assertEqual(document["rent"], "2840.00")
        self.assertEqual(document["unit"], "C-02")
        self.assertEqual(self.row("C-02")["status"], "Unverified")

        path = f"{self.pid}/doc/{did}"
        self.assertEqual(self.api(path)["pages"], [contents.decode().strip()])
        self.assertEqual(self.api(path + "?download=1", download=True), contents)
        review = {"category": "Rent adjustment", "unit": "C-02", "rent": "2840", "date": ""}
        self.change(f"doc/{did}", {**review, "unit": "X-99"}, status=400)
        self.change(f"doc/{did}", review)
        self.assertEqual(self.row("C-02")["status"], "Match")
        self.assertEqual(self.row("C-02")["source"], did)
        self.assertEqual([change["unit"] for change in self.prop["changes"]], ["C-02"])

        query = {"query": "Mietzinsanpassung"}
        search = self.api(f"{self.pid}/search", query)
        self.assertEqual(search["answer"], "")
        hit, = search["hits"]
        self.assertEqual((hit["doc_id"], hit["page"]), (did, 1))
        self.assertIn("Nettomietzins", hit["text"])

        record = json.loads(self.api(f"{self.pid}/export/record", download=True))["property"]
        self.assertEqual(record["id"], self.pid)
        self.assertEqual(record["rows"], self.prop["rows"])
        self.assertNotIn("pages", record["docs"][0])
        self.assertNotIn("original", record["docs"][0])
        report = self.api(f"{self.pid}/export/report", download=True).decode("utf-8-sig")
        rows = list(csv.DictReader(io.StringIO(report)))
        self.assertEqual(len(rows), 6)
        self.assertEqual(next(row for row in rows if row["unit"] == "C-02")["reviewed_net_chf"], "2840.00")
        roll = self.api(f"{self.pid}/export/roll", download=True).decode("utf-8-sig")
        self.change("roll", {"roll": roll})
        self.assertEqual(self.prop["rows"], record["rows"])

        self.change(f"doc/{did}", {"remove": True})
        self.api(path, status=404)
        self.api(path + "?download=1", status=404)
        self.assertEqual(self.api(f"{self.pid}/search", query)["hits"], [])
        self.assertEqual(self.prop["docs"], [])
        self.assertEqual(self.row("C-02")["status"], "Unverified")

    def test_concurrent_reviews_and_task_closure(self):
        initial = self.version
        task = {
            "unit": "B-01", "assignee": "Manager", "due": "2027-01-12",
            "title": "Check the deposit",
        }
        barrier = Barrier(2)

        def create(index):
            barrier.wait(timeout=5)
            payload = {**task, "title": f"Check deposit {index}"}
            return self.request(f"{self.pid}/tasks", payload, version=initial)[0]

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertEqual(sorted(executor.map(create, range(2))), [200, 409])
        self.refresh()
        self.assertEqual(self.version, initial + 1)
        created, = self.prop["tasks"]
        self.assertFalse(created["done"])
        close = {"id": created["id"], "done": True, "note": "Bank confirmed."}
        self.api(f"{self.pid}/tasks", close, version=initial, status=409)
        self.change("tasks", {**close, "note": "  "}, status=400)
        self.change("tasks", close)
        self.assertTrue(self.prop["tasks"][0]["done"])
        self.assertEqual(self.prop["tasks"][0]["note"], close["note"])
        self.assertIn("Deposit · Missing", self.row("B-01")["issues"])
        self.change("tasks", {**close, "done": False, "note": ""}, status=400)
        self.change("tasks", {**close, "done": False, "note": "Check the dates."})
        self.assertFalse(self.prop["tasks"][0]["done"])

    def test_portfolio_loads_only_the_selected_register(self):
        second = self.api("properties", {
            "name": "Another house", "owner": "Owner", "city": "Zug", "manager": "Manager",
        })["id"]
        state = self.api(f"state?property_id={second}")
        ids = {listing["id"] for listing in state["portfolio"]}
        self.assertTrue({self.pid, second} <= ids)
        self.assertEqual([p["id"] for p in state["properties"]], [second])
        self.assertTrue(all("rows" not in item and "docs" not in item for item in state["portfolio"]))


if __name__ == "__main__":
    unittest.main()
