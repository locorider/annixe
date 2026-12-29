#!/usr/bin/env python3
"""Compare workflow expectations against one local property revision."""

import argparse
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        self.print_usage(sys.stderr)
        raise SystemExit(2)


def credential(args):
    if args.demo:
        token = subprocess.check_output([Path(__file__).with_name("dev.sh").resolve(), "token"],
                                        text=True, stderr=subprocess.DEVNULL, timeout=10).strip()
    else:
        with os.fdopen(os.open(args.token_file, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb") as f:
            info = os.fstat(f.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                    or stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1 or info.st_size > 8194):
                raise ValueError
            token = f.read(8195).decode("ascii").strip()
    if len(token) > 8192 or not re.fullmatch(r"[\w-]+\.[\w-]+\.[\w-]+", token, re.ASCII):
        raise ValueError
    return token


def suite(path):
    with path.open("rb") as file:
        raw = file.read(1048577)
    if len(raw) > 1048576:
        raise ValueError
    cases = json.loads(raw)
    if not isinstance(cases, list) or not 1 <= len(cases) <= 30:
        raise ValueError
    fields = {"recipe", "id", "expected_units", "expected_created", "expected_skipped", "as_of"}
    for case in cases:
        if (not isinstance(case, dict) or case.keys() - fields
                or ("id" in case) == ("recipe" in case)
                or not isinstance(case.get("expected_units"), list)):
            raise ValueError
    return cases


def run(args):
    port = os.environ.get("HOUSEFILE_PORT", "8742")
    if (not re.fullmatch(r"[1-9][0-9]{0,15}", args.property_id) or int(args.property_id) > 2**53 - 1
            or not re.fullmatch(r"[1-9][0-9]{0,4}", port) or int(port) > 65535):
        raise ValueError
    cases = suite(args.suite)
    headers = {"Authorization": "Bearer " + credential(args), "X-Housefile": "1",
               "Content-Type": "application/json"}

    def request(body=None):
        conn = HTTPConnection("127.0.0.1", int(port), timeout=15)
        try:
            conn.request("GET" if body is None else "POST", f"/api/{args.property_id}/workflows",
                         body, headers)
            response = conn.getresponse()
            if response.status != 200:
                print(f"Workflow check stopped (HTTP {response.status}).", file=sys.stderr)
                raise SystemExit(2)
            payload = response.read(8388609)
            if len(payload) > 8388608:
                raise ValueError
            return json.loads(payload)
        finally:
            conn.close()

    index = request()
    version = index["version"]
    if type(version) is not int or version < 1:
        raise ValueError
    if args.version is not None and version != args.version:
        print("The property revision changed. Review the suite before retrying.", file=sys.stderr)
        return 2
    headers["If-Match"] = str(version)
    print(f"Property revision {version}")
    failures = 0
    for number, case in enumerate(cases, 1):
        case.setdefault("as_of", index["today"])
        result = request(json.dumps({**case, "op": "test"}))
        passed = result["passed"] is True
        failures += int(not passed)
        run = result["run"]
        created, skipped = run["created"], run["skipped"]
        if type(created) is not int or type(skipped) is not int:
            raise ValueError
        verdict = "PASS" if passed else "FAIL"
        print(f"{verdict} {number} · {len(run['units'])} matches · {len(result['missing'])} missing"
              f" · {len(result['unexpected'])} unexpected · {created} new · {skipped} already open")
    print(f"{len(cases)} tests · {failures} failed")
    return 1 if failures else 0


def main():
    parser = Arguments(description=__doc__, allow_abbrev=False)
    parser.add_argument("property_id", metavar="PROPERTY_ID")
    parser.add_argument("suite", type=Path)
    parser.add_argument("--version", type=int, help="require this property revision")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--demo", action="store_true", help="use the local development identity")
    mode.add_argument("--token-file", type=Path, help="owner access token in a private 0600 file")
    try:
        return run(parser.parse_args())
    except (OSError, HTTPException, ValueError, TypeError, KeyError, RecursionError, subprocess.SubprocessError):
        print("Check the workflow suite, property, local service and credentials.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
