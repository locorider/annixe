"""Run the integration suite against temporary, in-memory connector stand-ins."""

import contextlib
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import secrets
import subprocess
import sys
import threading


TENANT = "10000000-0000-4000-8000-000000000001"
DRAFT = "Draft ready for owner review."
MODEL = "draft-test:local"


def valid(payload):
    return (
        isinstance(payload, dict)
        and set(payload) == {"rule", "scope", "days", "as_of", "units", "purpose"}
        and payload["rule"] in {"lease_end", "overdue", "vacancy", "unknown", "repair", "mismatch", "missing"}
        and payload["scope"] in {"all", "rented", "vacant", "unknown"}
        and type(payload["days"]) is int and 0 <= payload["days"] <= 365
        and (payload["rule"] == "lease_end" or payload["days"] == 0)
        and date.fromisoformat(payload["as_of"]).isoformat() == payload["as_of"]
        and payload["purpose"] in {"summary", "checklist", "review"}
        and isinstance(payload["units"], list) and 1 <= len(payload["units"]) <= 200
        and all(re.fullmatch(r"\w[\w. /-]{0,31}", code) for code in payload["units"])
    )


@contextlib.contextmanager
def fixture(tenant=TENANT):
    token = secrets.token_urlsafe(24)
    calls = []
    calls_path = "/" + secrets.token_urlsafe(18)

    class Receiver(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def reply(self, value, status=200):
            data = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == calls_path + "/calls":
                return self.reply(list(calls))
            if self.path == "/api/status":
                return self.reply({"cloud": {"disabled": True}})
            self.reply({}, 404)

        def do_POST(self):
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if not 0 < n <= 512 * 1024 or self.headers.get_content_type() != "application/json":
                    return self.reply({}, 400)
                data = json.loads(self.rfile.read(n))
                if self.path == "/api/show" and data == {"model": MODEL}:
                    return self.reply({"details": {"format": "gguf"}})
                expected = None if self.path == "/api/chat" else "Bearer " + token
                if self.headers.get("Authorization") != expected:
                    return self.reply({}, 401)
                key = self.headers["Idempotency-Key"]
                if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,128}", key):
                    return self.reply({}, 400)
                target = {"/desk": "service", "/busy": "offline", "/api/chat": "local",
                          "/v1/chat/completions": "writer"}[self.path]
                payload = data
                if target in {"writer", "local"}:
                    system, user = data["messages"]
                    limit = ("max_completion_tokens" if target == "writer" else "options")
                    if (set(data) != {"model", "messages", "stream", limit} or
                            data["model"] != MODEL or data["stream"] is not False or
                            system["role"] != "system" or user["role"] != "user"):
                        return self.reply({}, 400)
                    payload = json.loads(user["content"])
                if not valid(payload):
                    return self.reply({}, 400)
            except (KeyError, ValueError, TypeError):
                return self.reply({}, 400)
            calls.append({"id": target, "key": key, "payload": payload})
            message = {"role": "assistant", "content": DRAFT}
            if target == "writer":
                return self.reply({"model": MODEL, "choices": [
                    {"finish_reason": "stop", "message": message}
                ]})
            if target == "local":
                return self.reply({"model": MODEL, "message": message,
                                   "done": True, "done_reason": "stop"})
            self.reply({"text": "This body must stay private."}, 503 if target == "offline" else 202)

    with ThreadingHTTPServer(("127.0.0.1", 0), Receiver) as httpd:
        base = f"http://127.0.0.1:{httpd.server_port}"

        def entry(identifier, label, provider, path):
            item = dict(id=identifier, label=label, provider=provider, url=base + path, tenant=tenant)
            if provider != "webhook":
                item["model"] = MODEL
            if provider != "ollama":
                item["bearer"] = "FIXTURE"
            return item

        entries = [
            entry("service", "Service desk", "webhook", "/desk"),
            entry("writer", "AI writer", "openai", "/v1/chat/completions"),
            entry("local", "Local assistant", "ollama", "/api/chat"),
            entry("offline", "Unavailable desk", "webhook", "/busy"),
        ]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            yield {
                "HOUSEFILE_CONNECTORS": json.dumps(entries),
                "HOUSEFILE_ALLOW_REMOTE_CONNECTORS": "0",
                "HOUSEFILE_CONNECTOR_FIXTURE_TOKEN": token,
                "HOUSEFILE_FIXTURE_URL": base + calls_path,
            }
        finally:
            httpd.shutdown()
            thread.join()


if __name__ == "__main__":
    if sys.argv[1:] != ["./scripts/dev.sh", "test"]:
        raise SystemExit("Run python3 -B tests/connector_fixture.py ./scripts/dev.sh test")
    with fixture() as settings:
        sys.exit(subprocess.call(sys.argv[1:], env=dict(os.environ, **settings)))
