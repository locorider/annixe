"""Check reviewed workflow delivery with the local Rust API and a disposable receiver."""

from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
import socket
import unittest
from urllib.parse import urlsplit

import connector_fixture
import rust_access
import rust_restore


def recipe(identifier="service", **changes):
    step = (dict(type="ai", connector=identifier, purpose="summary")
            if identifier in {"local", "writer"} else dict(type="webhook", connector=identifier))
    return dict({"name": "Check occupancy", "rule": "unknown", "days": 0,
                 "daily": False, "scope": "all", "steps": [step]}, **changes)


@contextmanager
def server(case, settings):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    env = dict(os.environ, HOUSEFILE_ORIGIN=origin, HOUSEFILE_PORT=str(port), **settings)
    with rust_restore.serve(port, config=env):
        case.origin, case.server = origin, ("127.0.0.1", port)
        client = case.client("office")
        client.pid = case.pid
        client.refresh()
        yield client


def recorded(settings):
    url = urlsplit(settings["HOUSEFILE_FIXTURE_URL"])
    con = HTTPConnection("127.0.0.1", url.port, timeout=2)
    try:
        con.request("GET", url.path + "/calls")
        return json.load(con.getresponse())
    finally:
        con.close()


class Deliveries(unittest.TestCase):
    def setUp(self):
        self.case = rust_access.Access()
        self.case.setUpClass()
        self.case.setUp()
        self.path = f"{self.case.pid}/workflows"
        fixture = connector_fixture.fixture(self.case.tenant)
        self.settings = fixture.__enter__()
        self.addCleanup(fixture.__exit__, None, None, None)

    def call(self, client, op, item, *, status=200, **kwargs):
        return client.api(self.path, dict(op=op, recipe=item, **kwargs),
                          version=client.version, status=status)

    def test_review_and_dispatch_each_protocol(self):
        with server(self.case, self.settings) as owner:
            entries = owner.api(self.path)["connectors"]
            self.assertEqual([e["id"] for e in entries], ["service", "writer", "local", "offline"])
            self.assertFalse(any(e["remote"] for e in entries))
            units = sorted(row["unit"] for row in owner.prop["rows"])
            for count, target in enumerate(["service", "writer", "local"]):
                item = recipe(target)
                preview = self.call(owner, "preview", item)
                self.assertEqual(preview["payload"]["units"], units)
                self.assertEqual(len(recorded(self.settings)), count)
                self.call(owner, "run", recipe("offline"), ticket=preview["ticket"], status=409)
                run = self.call(owner, "run", item, ticket=preview["ticket"])["run"]
                self.assertEqual(run["status"], "completed")
                self.assertEqual(run["output"], ("Accepted by destination." if target == "service"
                                                else connector_fixture.DRAFT))
                self.call(owner, "run", item, ticket=preview["ticket"], status=409)
                old = owner.version
                owner.refresh()
                self.assertEqual(owner.version, old + 2)
                calls = recorded(self.settings)
                self.assertEqual(len(calls), count + 1)
                self.assertEqual(calls[-1]["id"], target)
                self.assertEqual(calls[-1]["payload"], preview["payload"])
                self.assertEqual(len({c["key"] for c in calls}), len(calls))
            history = json.dumps(owner.api(self.path))
            for forbidden in ["127.0.0.1", "binding", "This body must stay private.",
                              self.settings["HOUSEFILE_CONNECTOR_FIXTURE_TOKEN"]]:
                self.assertFalse(forbidden in history)

    def test_disabled_empty_and_misconfigured_workflows_never_send(self):
        other = rust_access.Access()
        other.setUpClass()
        other.setUp()
        with server(self.case, self.settings) as owner:
            for role in ["limited", "read", "review"]:
                self.case.client(role).api(self.path, status=403)
            foreign = self.case.client("office", other.tenant)
            path = f"{other.pid}/workflows"
            self.assertEqual(foreign.api(path)["connectors"], [])
            foreign.api(path, dict(op="preview", recipe=recipe()), version=other.owner.version, status=400)
            self.call(owner, "preview", recipe("missing"), status=400)
            self.call(owner, "preview", recipe(daily=True), status=400)
            self.call(owner, "preview", recipe("writer", steps=[
                dict(type="webhook", connector="writer")
            ]), status=400)
            empty = recipe(rule="vacancy")
            review = self.call(owner, "preview", empty)
            self.assertIsNone(review["payload"])
            run = self.call(owner, "run", empty, ticket=review["ticket"])["run"]
            self.assertEqual(run["status"], "empty")
            self.assertEqual(recorded(self.settings), [])

    def test_destination_changes_expire_previews(self):
        with server(self.case, self.settings) as owner:
            ticket = self.call(owner, "preview", recipe())["ticket"]
        with connector_fixture.fixture(self.case.tenant) as replacement:
            with server(self.case, replacement) as owner:
                self.call(owner, "run", recipe(), ticket=ticket, status=409)
                self.assertEqual(recorded(replacement), [])
        self.assertEqual(recorded(self.settings), [])

    def test_ambiguous_delivery_needs_review_before_resending(self):
        item = recipe("offline")
        with server(self.case, self.settings) as owner:
            ticket = self.call(owner, "preview", item)["ticket"]
            result = self.call(owner, "run", item, ticket=ticket)["run"]
            self.assertEqual(result["status"], "uncertain")
            owner.refresh()
            ticket = self.call(owner, "preview", item)["ticket"]
            self.call(owner, "run", item, ticket=ticket, status=400)
            owner.change("workflows", dict(op="acknowledge", id=result["id"]))
            self.assertEqual(owner.api(self.path)["runs"][0]["status"], "reviewed")
            self.assertEqual(len(recorded(self.settings)), 1)


if __name__ == "__main__":
    unittest.main()
