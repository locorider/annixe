from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
import socket
import subprocess
import time
import unittest

import rust_access
import rust_api


BINARY = rust_api.ROOT / "target/debug/housefile"
RESTORED = "housefile_restore_test"


def restored_env(port, user="housefile_api"):
    url = (f"postgres://{user}@localhost:{os.environ['PGPORT']}/{RESTORED}"
           f"?host={os.environ['PGHOST']}&sslmode=disable")
    return dict(os.environ, HOUSEFILE_PORT=str(port), HOUSEFILE_ORIGIN=f"http://127.0.0.1:{port}",
                HOUSEFILE_DATABASE_URL=url)


def sql(db, query, tenant):
    return subprocess.check_output(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", f"tenant={tenant}", "-d", db],
        input=query, text=True, timeout=10,
    ).strip()


@contextmanager
def serve(port, *, config=None, host=None):
    with subprocess.Popen([BINARY], env=config or restored_env(port), stdout=subprocess.DEVNULL) as process:
        try:
            for _ in range(80):
                if process.poll() is not None:
                    raise RuntimeError("Housefile exited before the restored database was ready.")
                connection = HTTPConnection("127.0.0.1", port, timeout=1)
                try:
                    connection.request("GET", "/readyz", headers={"Host": host} if host else {})
                    if connection.getresponse().status == 200:
                        break
                except ConnectionRefusedError:
                    pass
                finally:
                    connection.close()
                time.sleep(0.1)
            else:
                raise TimeoutError("Restored Housefile did not become ready.")
            yield
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                raise


class Restore(unittest.TestCase):
    def test_isolated_restore_and_restart(self):
        # Use the same disposable-cluster guard and a fresh tenant for every restore.
        source = rust_access.Access()
        source.setUpClass()
        source.setUp()
        pid = source.pid
        keep = source.owner.change("upload", upload=("lease.txt", rust_access.LEASE))["id"]
        hidden = source.owner.change("upload", upload=("private.txt", rust_access.PRIVATE))["id"]
        removed = source.owner.change("upload", upload=("old.txt", b"Forgetmenot"))["id"]
        source.grant_document(keep)
        source.grant_document(removed)
        source.owner.change(f"doc/{removed}", {"remove": True})
        source.owner.change(f"doc/{keep}", rust_access.REVIEW)
        source.owner.change("tasks", rust_access.TASK)
        tenancy = {
            "unit": "A-02", "name": "Mira Rosenfeld", "email": "mira.rosenfeld@example.test",
            "phone": "+41 44 555 01 28", "start": "2021-04-01", "end": "2024-03-31",
        }
        tenancy["id"] = source.owner.change("tenancies", tenancy)["id"]
        source.owner.change("baseline", {})

        dump = source.fixtures / "housefile.dump"
        subprocess.run(["pg_dump", "--format=custom", "--file", dump, "housefile"],
                       check=True, timeout=30)
        subprocess.run(["createdb", "--template=template0", RESTORED], check=True, timeout=30)
        subprocess.run(["pg_restore", "--single-transaction", "--exit-on-error", "--no-owner",
                        "--dbname", RESTORED, dump], check=True, timeout=30)

        # Compare before the first request appends to the restored audit log.
        contents = """
            SELECT count(*) FROM hf.members;
            SELECT count(*) FROM hf.properties;
            SELECT count(*) FROM hf.document_access;
            SELECT count(*) FROM hf.audit;
            SELECT count(*) FROM hf.events;
            SELECT row_to_json(e) FROM hf.events e WHERE tenant=:'tenant' ORDER BY seq;
            SELECT row_to_json(o) FROM hf.event_offsets o WHERE tenant=:'tenant';
            SELECT row_to_json(a) FROM hf.audit a WHERE tenant=:'tenant' ORDER BY event;
            SELECT property_id, encode(sha256(data),'hex') FROM hf.registers
            WHERE tenant=:'tenant' ORDER BY property_id;
            SELECT id, encode(sha256(original),'hex') FROM hf.documents
            WHERE tenant=:'tenant' ORDER BY id;
        """
        self.assertEqual(sql("housefile", contents, source.tenant), sql(RESTORED, contents, source.tenant))

        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        wrong_key = source.fixtures / "wrong.key"
        wrong_key.write_bytes(os.urandom(32))
        for env in (dict(restored_env(port), HOUSEFILE_DATA_KEY_FILE=str(wrong_key)),
                    restored_env(port, "hf_dev_admin")):
            result = subprocess.run([BINARY], env=env, capture_output=True, text=True, timeout=8)
            self.assertGreater(result.returncode, 0)
            self.assertIn("database privileges, schema and key fingerprint", result.stderr)

        # Simulate proxy headers on loopback. TLS itself belongs to the external proxy.
        config = restored_env(port)
        url_file = source.fixtures / "database-url"
        url_file.write_text(config.pop("HOUSEFILE_DATABASE_URL"))
        host = "api.example.test"
        config.update(HOUSEFILE_ORIGIN=f"https://{host}", HOUSEFILE_DATABASE_URL_FILE=str(url_file))
        mixed = subprocess.run([BINARY], env=config, capture_output=True, text=True, timeout=8)
        self.assertGreater(mixed.returncode, 0)
        self.assertIn("development issuer", mixed.stderr)
        config["HOUSEFILE_ISSUER"] = "https://identity.example.test"
        with serve(port, config=config, host=host):
            for route, status in [("/", 404), ("/static/site.js", 404), ("/api/state", 401)]:
                connection = HTTPConnection("127.0.0.1", port, timeout=3)
                try:
                    connection.request("GET", route, headers={
                        "Host": host, "X-Housefile": "1", "Authorization": "Bearer " + source.owner.token,
                    })
                    response = connection.getresponse()
                    self.assertEqual(response.status, status)
                    self.assertTrue(response.getheader("Strict-Transport-Security"))
                finally:
                    connection.close()

        owner, limited = source.client("office"), source.client("limited")
        for client in (owner, limited):
            client.origin = f"http://127.0.0.1:{port}"
            client.server = ("127.0.0.1", port)
            client.pid = pid
        lease = f"{pid}/doc/{keep}?download=1"
        private = f"{pid}/doc/{hidden}?download=1"
        with serve(port):
            owner.refresh()
            self.assertEqual(owner.prop, source.owner.prop)
            self.assertEqual(owner.api(f"{pid}/tenancies"),
                             {"version": owner.version, "tenancies": [tenancy]})
            self.assertNotIn("tenancies", owner.prop)
            snapshot = json.dumps(owner.prop)
            for field in ("name", "email", "phone", "start", "end"):
                self.assertNotIn(tenancy[field], snapshot)
            limited.api(f"{pid}/tenancies", status=403)
            self.assertEqual(owner.api(private, download=True), rust_access.PRIVATE)
            self.assertEqual(owner.api(lease, download=True), rust_access.LEASE)
            owner.api(f"{pid}/doc/{removed}?download=1", status=404)
            self.assertEqual(owner.api(f"{pid}/search", {"query": "Forgetmenot"})["hits"], [])
            limited.refresh()
            self.assertEqual(limited.prop["access"], "documents")
            self.assertEqual([d["id"] for d in limited.prop["docs"]], [keep])
            self.assertEqual(limited.api(lease, download=True), rust_access.LEASE)
            limited.api(private, status=404)
            limited.api(f"{pid}/export/record", status=403)
            owner.change(f"doc/{keep}", {"remove": True})

        with serve(port):
            owner.refresh()
            self.assertEqual(owner.version, source.owner.version + 1)
            self.assertEqual(owner.api(f"{pid}/tenancies")["tenancies"], [tenancy])
            self.assertEqual([d["id"] for d in owner.prop["docs"]], [hidden])
            self.assertEqual(owner.api(private, download=True), rust_access.PRIVATE)
            self.assertEqual(owner.api(f"{pid}/search", {"query": "Cornflower"})["hits"], [])
            limited.refresh()
            self.assertEqual(limited.prop["docs"], [])
            for client in (owner, limited):
                client.api(lease, status=404)
                client.api(f"{pid}/doc/{removed}", status=404)
        self.assertEqual(sql(RESTORED, """
            SELECT object_id FROM hf.audit WHERE tenant=:'tenant' AND changed
            AND actor='office' AND action='Removed document' ORDER BY event;
            SELECT count(*) FROM hf.document_access WHERE tenant=:'tenant';
        """, source.tenant).splitlines(), [str(removed), str(keep), "0"])
        self.assertEqual(source.owner.api(lease, download=True), rust_access.LEASE)


if __name__ == "__main__":
    unittest.main()
