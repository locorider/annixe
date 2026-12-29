"""Set up the fictional Lindengasse property through the local review API."""

import argparse
import csv
from datetime import date, timedelta
from hashlib import sha256
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
from uuid import uuid4


PROPERTY = {"name": "Lindengasse 14", "city": "Zürich",
            "owner": "Birch Family Office", "manager": "Limmat Verwaltung"}
TASK = {"unit": "A-02", "title": "Confirm the CHF 60 rent difference",
        "due": "2027-01-15", "assignee": "Asset manager"}
ROLL_DIGEST = "fe6ab69769ceca4b3ab74fa5952b53a2d97a585fcd61a604b983abd2aad570b2"
ORIGINAL_REVISION = 27
REFUSAL = "No tenancies added. This requires the original, unedited Lindengasse example."


def example_documents(rows):
    documents = []

    def add(category, unit, description, rent="", checked=True):
        name = (category + " " + unit).strip() + ".txt"
        text = f"{category}\nLindengasse 14, Zürich\n"
        if unit:
            text += f"Unit: {unit}\n"
        text += description + "\nFictional training record."
        documents.append({"name": name, "text": text, "category": category, "unit": unit,
                          "rent": f"{rent}.00" if rent else "", "reviewed": checked})

    for row in rows:
        code = row["unit"]
        rent = int(row["monthly_net_chf"]) - (100 if row["adjustment_required"] == "yes" else 0)
        add("Lease", code, f"Monthly net rent: CHF {rent}.00\nNotice period: three months in writing.",
            rent, code != "C-01")
        if row["deposit_required"] == "yes" and code != "B-01":
            add("Deposit", code, "Security deposit held at the bank.")
    add("Rent adjustment", "A-02", "Monthly net rent: CHF 2020.00\nEffective 1 October 2026.", 2020)
    add("Insurance", "", "Building insurance covers water and fire damage. Deductible: CHF 1,000 per claim.")
    add("Maintenance", "", "A specialist inspects the lift quarterly.")
    return documents


def original_property(state, rows, documents, revision=ORIGINAL_REVISION):
    if (state["role"] != "owner" or len(state["portfolio"]) != 1
            or len(state["properties"]) != 1):
        raise SystemExit(REFUSAL)
    listing = state["portfolio"][0]
    prop = state["properties"][0]
    identity = {**PROPERTY, "access": "owner", "id": listing["id"]}
    if (any(record.get(key) != value for record in (listing, prop) for key, value in identity.items())
            or prop["version"] != revision or len(prop["events"]) != revision
            or prop["history_truncated"] or prop["baseline"] is not None or prop["changes"]
            or prop["unmatched"] or listing["document_count"] != len(documents)):
        raise SystemExit(REFUSAL)

    units = [(row["unit"], row["expected"], row["dep"], row["adj"]) for row in prop["rows"]]
    expected = [(row["unit"], row["monthly_net_chf"] + ".00", row["deposit_required"] == "yes",
                 row["adjustment_required"] == "yes") for row in rows]
    flagged = {row["unit"] for row in prop["rows"] if row["issues"]}
    if (units != expected or flagged != {"A-02", "B-01", "C-01", "C-02"}
            or prop["rows"][1]["delta"] != "60.00"):
        raise SystemExit(REFUSAL)
    tasks = [{key: value for key, value in task.items() if key != "id"} for task in prop["tasks"]]
    if tasks != [{**TASK, "done": False, "note": ""}]:
        raise SystemExit(REFUSAL)
    saved = {doc["name"]: doc for doc in prop["docs"]}
    if len(saved) != len(documents) or len(prop["docs"]) != len(documents):
        raise SystemExit(REFUSAL)
    for doc in documents:
        actual = saved.get(doc["name"], {})
        if (actual.get("digest") != sha256(doc["text"].encode()).hexdigest()
                or actual.get("date") != ""
                or any(actual.get(key) != doc[key] for key in ("category", "unit", "rent", "reviewed"))):
            raise SystemExit(REFUSAL)
    return prop["id"]


def households(today):
    def day(offset):
        return (today + timedelta(days=offset)).isoformat()

    for unit, name, email, start, end in [
        ("A-01", "Noémie Vollen", "noemie", -365, None),
        ("A-02", "Lina Feld", "lina", -470, 30),
        ("A-02", "Dario Eichen", "dario", 31, None),
        ("B-01", "Elif Moor", "elif", -220, None),
        ("B-02", "Mara Lenz", "mara", -610, -92),
        ("B-02", "Nils Wengi", "nils", -91, None),
        ("C-02", "Sofia Bär", "sofia", -550, None),
    ]:
        yield {"unit": unit, "name": name, "email": email + "@example.test", "phone": "",
               "start": day(start), "end": day(end) if end is not None else ""}


def str_key(record):
    return record["unit"], record["start"]


def furnish(edit, tenancies, today):
    layouts = [
        ("A-01", 0, 1, "72", "3.5"), ("A-02", 0, 2, "65.5", "2.5"),
        ("B-01", 1, 1, "89", "4.5"), ("B-02", 1, 2, "80", "3.5"),
        ("C-01", 2, 1, "94", "4.5"), ("C-02", 2, 2, "96.5", "4.5"),
        ("D-01", 3, 1, "123", "5.5"),
    ]
    units = [dict(unit=u, level=f, position=p, area=a, rooms=r) for u, f, p, a, r in layouts]
    units[-1].update(vacant_since=(today - timedelta(days=16)).isoformat(), asking="3450")
    edit("plan", {"units": units})
    household = next((t["id"] for t in tenancies if t["unit"] == "A-02"
                      and t["start"] <= today.isoformat() and (not t["end"] or t["end"] >= today.isoformat())), None)
    case = edit("maintenance", dict(op="create", unit="A-02", tenancy=household,
                title="Kitchen tap dripping", details="The tap drips when closed. Please arrange a visit."))["id"]
    edit("maintenance", dict(op="assign", id=case, assignee="Hausdienst Zürich",
                             due=(today + timedelta(days=5)).isoformat()))
    edit("maintenance", dict(op="quote", id=case, contractor="Limmat Sanitär", amount="245.00"))
    edit("maintenance", dict(op="create", unit="", title="Entrance light flickers",
                             details="Check the bulb and the motion sensor near the entrance."))
    for code, amount in [("A-01", "2100"), ("A-02", "1960"), ("B-01", "2420"),
                         ("B-02", "2350"), ("C-02", "2840")]:
        charge = edit("finance", dict(kind="charge", unit=code, date=(today-timedelta(days=12)).isoformat(),
                      amount=amount, reference="Example rent " + code))["id"]
        edit("finance", dict(kind="payment", charge_id=charge, date=(today-timedelta(days=8)).isoformat(),
                            amount="1700" if code == "A-02" else amount, reference="Example receipt " + code))
    edit("finance", dict(kind="expense", unit="", date=today.isoformat(), amount="160", reference="Lift service"))
    edit("finance", dict(kind="valuation", date=today.isoformat(), amount="3150000", reference="Example valuation"))
    edit("finance", dict(kind="scenario", title="Window insulation", budget="36000", months=2,
                        lost_rent="0", added_rent="0", savings="320", extra_cost="20"))
    print("Fictional building ready. Open A-02 to see the handover or D-01 for a vacant unit.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--add-example-tenancies", action="store_true",
                        help="Add fictional households only to the original, unedited demo.")
    parser.add_argument("--add-example-building", action="store_true",
                        help="Extend only the original, unedited seven-household example.")
    args = parser.parse_args()
    if args.add_example_tenancies and args.add_example_building:
        raise SystemExit(REFUSAL)
    token = subprocess.check_output(["./scripts/dev.sh", "token"], text=True).strip()
    port = int(os.environ.get("HOUSEFILE_PORT", "8742"))

    def request(path, data=None, *, revision=None, upload=None):
        headers = {"X-Housefile": "1", "Authorization": "Bearer " + token}
        if revision is not None:
            headers["If-Match"] = str(revision)
        body = None
        if upload:
            name, text = upload
            boundary = uuid4().hex
            headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
            body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
                    f"Content-Type: text/plain\r\n\r\n{text}\r\n--{boundary}--\r\n").encode()
        elif data is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(data).encode()
        connection = HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            connection.request("GET" if body is None else "POST", "/api/" + path, body, headers)
            response = connection.getresponse()
            if response.status != 200:
                raise SystemExit(f"Sample setup stopped at {path} (HTTP {response.status}). Check the register before retrying.")
            return json.loads(response.read())
        finally:
            connection.close()

    state = request("state")
    if state["portfolio"] and not (args.add_example_tenancies or args.add_example_building):
        return
    roll = Path("samples/rent-roll.csv").read_text(encoding="utf-8")
    if sha256(roll.encode()).hexdigest() != ROLL_DIGEST or state["role"] != "owner":
        raise SystemExit(REFUSAL)
    rows = list(csv.DictReader(roll.splitlines()))
    documents = example_documents(rows)
    if args.add_example_building:
        revision = 34
        pid = original_property(state, rows, documents, revision)
    elif args.add_example_tenancies:
        pid = original_property(state, rows, documents)
        revision = ORIGINAL_REVISION
    else:
        pid = request("properties", {**PROPERTY, "roll": roll})["id"]
        revision = 1

    def edit(path, data=None, upload=None):
        nonlocal revision
        result = request(f"{pid}/{path}", data, revision=revision, upload=upload)
        revision += 1
        return result

    if args.add_example_building:
        saved = request(f"{pid}/tenancies")
        actual = [{k: v for k, v in t.items() if k != "id"} for t in saved["tenancies"]]
        reference = next((t["start"] for t in actual if t["unit"] == "A-01"), None)
        if saved["version"] != revision or not reference:
            raise SystemExit(REFUSAL)
        expected = households(date.fromisoformat(reference) + timedelta(days=365))
        if sorted(actual, key=str_key) != sorted(expected, key=str_key):
            raise SystemExit(REFUSAL)
        if any(u["plan"] for u in request(f"{pid}/plan")["units"]):
            raise SystemExit(REFUSAL)
        furnish(edit, saved["tenancies"], date.fromisoformat(state["today"]))
        return

    if not args.add_example_tenancies:
        for doc in documents:
            doc_id = edit("upload", upload=(doc["name"], doc["text"]))["id"]
            if doc["reviewed"]:
                edit(f"doc/{doc_id}", {key: doc[key] for key in ("category", "unit", "rent")})
        edit("tasks", TASK)
        state = request(f"state?property_id={pid}")
        if original_property(state, rows, documents) != pid:
            raise SystemExit(REFUSAL)

    if request(f"{pid}/tenancies") != {"version": revision, "tenancies": []}:
        raise SystemExit(REFUSAL)
    added = []
    for lease in households(date.fromisoformat(state["today"])):
        added.append({**lease, "id": edit("tenancies", lease)["id"]})
    saved = request(f"{pid}/tenancies")
    if saved["version"] != revision or sorted(saved["tenancies"], key=lambda row: row["id"]) != sorted(
            added, key=lambda row: row["id"]):
        raise SystemExit("Check the saved household records before continuing.")
    furnish(edit, saved["tenancies"], date.fromisoformat(state["today"]))


if __name__ == "__main__":
    main()
