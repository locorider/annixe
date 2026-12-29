#!/usr/bin/env python3
"""Check saved local workflows for one development property."""

from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
import sys

def check(pid, port, token):
    if not pid.isascii() or not pid.isdecimal() or int(pid) < 1:
        raise ValueError("Check the property number.")
    headers = {"X-Housefile": "1", "Authorization": "Bearer " + token,
               "Content-Type": "application/json"}

    def request(body=None):
        conn = HTTPConnection("127.0.0.1", port, timeout=20)
        try:
            conn.request("POST" if body else "GET", f"/api/{pid}/workflows", body, headers)
            response = conn.getresponse()
            if response.status != 200:
                raise RuntimeError(f"Workflow request failed (HTTP {response.status}). Review run history.")
            return json.loads(response.read())
        finally:
            conn.close()

    index = request()
    version = index["version"]
    for item in index["saved"]:
        if not item["recipe"]["daily"] or item.get("last_daily") == index["today"]:
            continue
        headers["If-Match"] = str(version)
        run = request(json.dumps({"op": "daily", "id": item["id"]}))["run"]
        print(f"Workflow {item['id']} · {len(run['units'])} matches · {run['created']} new follow-ups")
        version += 1


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: ./scripts/daily.py PROPERTY_ID")
    folder = Path(__file__).resolve().parent
    token = subprocess.check_output([folder / "dev.sh", "token"], text=True).strip()
    check(sys.argv[1], int(os.getenv("HOUSEFILE_PORT", "8742")), token)
