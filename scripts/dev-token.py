#!/usr/bin/env python3
import argparse
import base64
import json
import subprocess
import time
import uuid
from pathlib import Path


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def encode(fields):
    return b64(json.dumps(fields, separators=(",", ":")).encode())


def main():
    parser = argparse.ArgumentParser(
        description="Issue a 15-minute test token for a local Housefile instance. MFA is simulated."
    )
    parser.add_argument("signing_key", type=Path)
    parser.add_argument("tenant_id", type=uuid.UUID)
    parser.add_argument("subject")
    args = parser.parse_args()
    if not args.tenant_id.int:
        parser.error("Choose a nonzero tenant UUID.")
    if (not args.subject or len(args.subject.encode()) > 255
            or args.subject.strip() != args.subject or not args.subject.isprintable()):
        parser.error("Use a printable subject of 1 to 255 bytes without surrounding spaces.")

    now = int(time.time())
    header = encode({"alg": "RS256", "typ": "at+jwt"})
    claims = encode({
        "iss": "https://id.housefile.test",
        "aud": "housefile-api",
        "sub": args.subject,
        "tenant_id": str(args.tenant_id),
        "iat": now,
        "nbf": now,
        "exp": now + 900,
        "amr": ["mfa"],
        "client_id": "housefile-local",
        "jti": str(uuid.uuid4()),
    })
    payload = header + b"." + claims
    signature = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", str(args.signing_key.resolve())],
        input=payload, stdout=subprocess.PIPE, check=True,
    ).stdout
    print((payload + b"." + b64(signature)).decode("ascii"))


if __name__ == "__main__":
    main()
