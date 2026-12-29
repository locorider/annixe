"""Preview a single RFC 5322 message on stdin. Never resolve references."""

import base64
from email import policy
from email.parser import BytesParser
import hashlib
from html.parser import HTMLParser
import json
import resource
import signal
import sys
import unicodedata

LIMIT = 1024 * 1024


def cap(kind, n):
    bound = min(x for x in (n, *resource.getrlimit(kind)) if x != resource.RLIM_INFINITY)
    resource.setrlimit(kind, (bound, bound))


class BodyText(HTMLParser):
    hidden = {"script", "style", "head", "template", "noscript", "svg"}
    breaks = {"br", "div", "p", "li", "tr", "hr", "blockquote"}

    def __init__(self):
        super().__init__()
        self.text = []
        self.depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in self.hidden:
            self.depth += 1
        if tag in self.breaks and not self.depth:
            self.text.append("\n")

    def handle_endtag(self, tag):
        if tag in self.hidden:
            self.depth = max(0, self.depth - 1)
        if tag in self.breaks and not self.depth:
            self.text.append("\n")

    def handle_data(self, data):
        if not self.depth:
            self.text.append(data)


def header(msg, key):
    value = " ".join(str(msg.get(key, "")).split())
    if len(value) > 1024:
        raise ValueError
    return "".join(c if not unicodedata.category(c).startswith("C") else " " for c in value)


def extract_text(part, raw):
    charset = (part.get_content_charset() or "utf-8").lower()
    if charset not in {"utf-8", "utf8", "us-ascii", "ascii", "iso-8859-1", "iso-8859-15",
                       "windows-1252", "cp1252", "latin1"}:
        return None
    try:
        text = raw.decode(charset)
    except UnicodeError:
        return None
    if part.get_content_type() == "text/html":
        parser = BodyText()
        parser.feed(text)
        parser.close()
        text = "\n".join(line.strip() for line in "".join(parser.text).splitlines() if line.strip())
    return "".join(c for c in text if c in "\t\r\n" or not unicodedata.category(c).startswith("C")).strip()


def file_part(part, raw, name):
    fingerprint = hashlib.sha256(raw).hexdigest()
    stem, _, suffix = name.rpartition(".")
    suffix = suffix.lower()
    safe = "".join(c if c.isalnum() or c in " ._()-+'’," else "_" for c in stem[:130]).strip(". ")
    if not any(c.isalnum() for c in safe):
        safe = "Attachment " + fingerprint[:12]
    mime = part.get_content_type()
    if not name and mime == "application/pdf":
        suffix = "pdf"
    pdf = (suffix == "pdf" and mime in {"application/pdf", "application/octet-stream"}
           and raw.startswith(b"%PDF-") and raw.rstrip().endswith(b"%%EOF"))
    plain = (suffix in {"txt", "md"}
             and mime in {"text/plain", "text/markdown", "application/octet-stream"})
    if not 0 < len(raw) <= LIMIT or not (plain or pdf):
        return None
    if plain:
        try:
            text = raw.decode("utf-8")
        except UnicodeError:
            return None
        if (not text.strip() or text.lstrip("\ufeff").lstrip().startswith("%PDF-")
                or any(unicodedata.category(c) == "Cc" and c not in "\t\r\n\f" for c in text)):
            return None
    return {"name": safe + "." + suffix, "bytes": len(raw), "sha256": fingerprint,
            "base64": base64.b64encode(raw).decode("ascii")}


def preview(raw):
    if not 0 < len(raw) <= LIMIT or b"\0" in raw:
        raise ValueError
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    keys = ("Subject", "From", "To", "Date", "Message-ID")
    if (not msg.get("From") or any(len(msg.get_all(k, [])) > 1 for k in keys)
            or msg.get_content_type() in {"multipart/encrypted", "application/pkcs7-mime"}):
        raise ValueError
    meta = {k: header(msg, k) for k in keys}
    bodies = {}
    files = []
    skipped = 0
    stack = [(msg, 0)]
    count = 0
    while stack:
        part, depth = stack.pop()
        count += 1
        if count > 64 or depth > 8 or part.defects or len(part.keys()) > 256:
            raise ValueError
        mime = part.get_content_type()
        name = part.get_filename() or ""
        attachment = bool(name) or part.get_content_disposition() == "attachment"
        if mime.startswith("message/") or mime == "multipart/encrypted" or (part.is_multipart() and attachment):
            skipped += 1
            continue
        if part.is_multipart():
            stack.extend((p, depth + 1) for p in reversed(list(part.iter_parts())))
            continue
        if str(part.get("Content-Transfer-Encoding", "7bit")).lower() not in {
                "7bit", "8bit", "binary", "base64", "quoted-printable"}:
            skipped += 1
            continue
        payload = part.get_payload(decode=True)
        if not isinstance(payload, bytes) or part.defects:
            raise ValueError
        if not attachment and mime in {"text/plain", "text/html"}:
            text = extract_text(part, payload)
            if text and mime not in bodies and len(text.encode("utf-8")) <= LIMIT // 2:
                bodies[mime] = text
            else:
                skipped += 1
            continue
        item = file_part(part, payload, name)
        if item is None:
            skipped += 1
        elif len(files) == 20:
            raise ValueError
        else:
            files.append(item)
    return {"headers": meta, "sha256": hashlib.sha256(raw).hexdigest(),
            "body": bodies.get("text/plain") or bodies.get("text/html", ""),
            "converted_html": "text/plain" not in bodies and "text/html" in bodies,
            "attachments": files, "skipped": skipped}


if __name__ == "__main__":
    signal.alarm(5)
    cap(resource.RLIMIT_CPU, 4)
    cap(resource.RLIMIT_CORE, 0)
    cap(resource.RLIMIT_FSIZE, 0)
    if sys.platform.startswith("linux"):
        cap(resource.RLIMIT_AS, 256 * LIMIT)
    sys.stdout.buffer.write(json.dumps(preview(sys.stdin.buffer.read(LIMIT + 1)),
                                       ensure_ascii=False).encode("utf-8"))
