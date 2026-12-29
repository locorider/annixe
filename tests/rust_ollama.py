import os
import socket
import unittest

import rust_access
import rust_restore


class Drafts(unittest.TestCase):
    def test_an_explicit_request_requires_the_current_model_and_permitted_sources(self):
        case = rust_access.Access()
        case.setUpClass()
        case.setUp()
        owner, pid = case.owner, case.pid
        self.assertIsNone(owner.api("state")["settings"]["local_model"])
        did = owner.change("upload", upload=("draft.txt", rust_access.LEASE))["id"]
        query = {"query": "Cornflower"}
        search = owner.api(f"{pid}/search", query)
        self.assertEqual(search["answer"], "")
        hit, = search["hits"]
        self.assertEqual(hit["doc_id"], did)
        payload = dict(query, model="housefile-test:local",
                       sources=[[did, hit["page"], hit["text"]]])
        path = f"{pid}/draft"
        owner.api(path, payload, status=400)
        owner.api(path, dict(payload, endpoint="other"), status=422)
        owner.api(f"{pid}/search", dict(query, generate=True), status=422)
        version = owner.version

        # Every enabled request below fails before Housefile contacts Ollama.
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        origin = f"http://127.0.0.1:{port}"
        env = dict(os.environ, HOUSEFILE_ORIGIN=origin, HOUSEFILE_PORT=str(port),
                   HOUSEFILE_OLLAMA_MODEL=payload["model"], OLLAMA_NO_CLOUD="1")
        with rust_restore.serve(port, config=env):
            case.origin, case.server = origin, ("127.0.0.1", port)
            client = case.client("office")
            self.assertEqual(client.api("state")["settings"]["local_model"], payload["model"])
            client.api(path, dict(payload, model="other"), status=400)
            for sources in [[], [[did, hit["page"], "modified"]], [[did, 99, hit["text"]]],
                            payload["sources"] * 2]:
                client.api(path, dict(payload, sources=sources), status=400)
            case.grant_document(did)
            limited = case.client("limited")
            self.assertEqual(limited.api(f"{pid}/search", query), search)
            case.sql("DELETE FROM hf.document_access WHERE tenant=:'tenant' AND subject='limited';")
            limited.api(path, payload, status=400)
            case.sql("DELETE FROM hf.property_access WHERE tenant=:'tenant' AND subject='limited';")
            limited.api(path, payload, status=404)

        owner.refresh()
        self.assertEqual(owner.version, version)
        events = case.sql("""
            SELECT action FROM hf.audit WHERE tenant=:'tenant' AND NOT changed
            AND action LIKE '%draft' ORDER BY event;
        """)
        self.assertEqual(events.splitlines(), ["Rejected local draft"] * 7)
        self.assertNotIn(query["query"], (case.fixtures / "server.log").read_text())


if __name__ == "__main__":
    unittest.main()
