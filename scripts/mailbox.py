#!/usr/bin/env python3
"""Stage a small batch from one dedicated IMAP review folder."""

import fcntl
import hashlib
import imaplib
import os
from pathlib import Path
import re
import secrets
import ssl
import stat
import sys

MAX_SIZE = 1024 * 1024
MAX_BATCH = 10
MAX_FOLDER = 500
MAX_STAGED = 100
ROOT = Path(__file__).resolve().parents[1]


class BoundedIMAP(imaplib.IMAP4_SSL):
    # Check server-declared literals before imaplib reads them.
    remaining = (MAX_BATCH + 1) * MAX_SIZE

    def read(self, size):
        if not 0 <= size <= min(MAX_SIZE, self.remaining):
            raise ValueError
        self.remaining -= size
        return super().read(size)

    def readline(self):
        line = super().readline()
        self.remaining -= len(line)
        if self.remaining < 0:
            raise ValueError
        return line


def private(path, directory=False):
    path = Path(path)
    if not path.is_absolute() or path.resolve(strict=True).is_relative_to(ROOT):
        raise ValueError
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | (os.O_DIRECTORY if directory else os.O_NONBLOCK))
    info = os.fstat(fd)
    if (info.st_uid != os.getuid() or info.st_mode & 0o077
            or (not directory and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1))):
        os.close(fd)
        raise ValueError
    return fd


def fetch(client, uid):
    status, parts = client.uid("FETCH", uid, f"(UID RFC822.SIZE BODY.PEEK[]<0.{MAX_SIZE}>)")
    if status != "OK" or len(parts) != 2 or not isinstance(parts[0], tuple):
        raise ValueError
    start, body = parts[0]
    # A server may put the UID and total size after the literal.
    fields = (start + b" " + parts[1]).upper()
    if (re.findall(rb"\bUID (\d+)\b", fields) != [uid]
            or re.findall(rb"\bRFC822\.SIZE (\d+)\b", fields) != [str(len(body)).encode()]
            or not re.search(rb"BODY\[\](?:<0>)? \{\d+\}$", start.upper())
            or not 0 < len(body) <= MAX_SIZE):
        raise ValueError
    return body


def save(directory, filename, body):
    temp = ".pending-" + secrets.token_hex(16)
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(body)
            out.flush()
            os.fsync(out)
        os.link(temp, filename, src_dir_fd=directory, dst_dir_fd=directory)
    finally:
        os.unlink(temp, dir_fd=directory)


def stage(client, directory, host, account, folder, token):
    if "AUTH=XOAUTH2" not in client.capabilities:
        raise ValueError
    auth = b"user=" + account.encode() + b"\x01auth=Bearer " + token + b"\x01\x01"
    replies = iter((auth, b""))
    if client.authenticate("XOAUTH2", lambda _: next(replies))[0] != "OK":
        raise ValueError
    status, counts = client.select(f'"{folder}"', readonly=True)
    if status != "OK" or len(counts) != 1 or not 0 <= int(counts[0]) <= MAX_FOLDER:
        raise ValueError
    code, values = client.response("UIDVALIDITY")
    if code != "UIDVALIDITY" or len(values) != 1 or not re.fullmatch(rb"[1-9]\d{0,9}", values[0]):
        raise ValueError
    scope = b"\0".join([host.encode(), account.encode(), folder.encode(), values[0], b""])
    status, rows = client.uid("SEARCH", None, "UNDELETED", "SMALLER", str(MAX_SIZE + 1))
    if status != "OK" or len(rows) != 1 or len(rows[0]) > 11 * MAX_FOLDER:
        raise ValueError
    uids = rows[0].split()
    if len(uids) > MAX_FOLDER or any(not re.fullmatch(rb"[1-9]\d{0,9}", uid) for uid in uids):
        raise ValueError
    existing = set(os.listdir(directory))
    slots = min(MAX_BATCH, MAX_STAGED - len(existing))
    if slots <= 0:
        raise ValueError
    created = 0
    for uid in sorted(set(uids), key=int, reverse=True):
        filename = hashlib.sha256(scope + uid).hexdigest() + ".eml"
        if filename in existing:
            continue
        save(directory, filename, fetch(client, uid))
        created += 1
        if created >= slots:
            break
    return created


def run(config):
    if config.get("ANNIXE_MAILBOX_ENABLED") != "1":
        raise ValueError
    host = config["ANNIXE_MAILBOX_HOST"].lower()
    account = config["ANNIXE_MAILBOX_ACCOUNT"]
    folder = config["ANNIXE_MAILBOX_FOLDER"]
    if (len(host) > 253 or "." not in host
            or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", s) for s in host.split("."))
            or not re.fullmatch(r"[!-~]{1,254}", account)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_ ./-]{0,119}", folder)
            or folder != folder.strip() or folder.upper() == "INBOX"):
        raise ValueError
    secret = config["ANNIXE_MAILBOX_TOKEN_FILE"]
    staging = config["ANNIXE_MAILBOX_STAGE"]
    if Path(secret).resolve().is_relative_to(Path(staging).resolve()):
        raise ValueError
    with os.fdopen(private(secret), "rb") as stream:
        token = stream.read(16387).removesuffix(b"\n").removesuffix(b"\r")
        if not re.fullmatch(rb"[!-~]{1,16384}", token):
            raise ValueError
    directory = private(staging, directory=True)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_default_certs()
        with BoundedIMAP(host, 993, ssl_context=context, timeout=15) as client:
            return stage(client, directory, host, account, folder, token)
    finally:
        os.close(directory)


def main():
    if len(sys.argv) != 1 or os.environ.get("ANNIXE_MAILBOX_ENABLED") != "1":
        print("Mailbox staging is disabled. Configure the bridge without command-line arguments.", file=sys.stderr)
        return 2
    try:
        count = run(os.environ)
    except Exception:
        # IMAP errors can contain addresses, message content or authentication challenges.
        print("Staging stopped. Check configuration, permissions, folder limits and existing files.", file=sys.stderr)
        return 1
    print(f"Staged {count} new messages for manual review.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
