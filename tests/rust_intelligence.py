from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import unittest
import zlib

import rust_access


def pdf(*pages):
    """Build a small PDF with its own cross-reference table and no external assets."""
    refs = " ".join(f"{4 + 2*i} 0 R" for i in range(len(pages)))
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Count {len(pages)} /Kids [{refs}] >>".encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for page in pages:
        content = len(objects) + 2
        objects.append((
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 620 240] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content} 0 R >>"
        ).encode())
        if isinstance(page, bytes):
            body = page
        else:
            body = ("BT /F1 19 Tf 28 200 Td 30 TL " + "".join(
                f"({line}) Tj T* " for line in page.splitlines()
            ) + "ET").encode()
        objects.append(f"<< /Length {len(body)} >>\nstream\n".encode() + body + b"\nendstream")
    result = bytearray(b"%PDF-1.5\n")
    offsets = []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(result))
        result.extend(f"{i} 0 obj\n".encode() + body + b"\nendobj\n")
    start = len(result)
    result.extend(f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        result.extend(f"{offset:010} 00000 n \n".encode())
    result.extend(f"trailer\n<< /Root 1 0 R /Size {len(objects)+1} >>\nstartxref\n{start}\n%%EOF\n".encode())
    return bytes(result)


def image_only_page():
    # Rasterise a fictional lease once so the scanned page has no hidden text layer.
    pixels = subprocess.check_output([
        os.environ["HOUSEFILE_PDF_PYTHON"], "-I", "-B", "-c", """
import pypdfium2, sys
with pypdfium2.PdfDocument(sys.stdin.buffer.read()) as doc:
    bitmap = doc[0].render(scale=2, grayscale=True)
    assert bitmap.stride == 1240 and bitmap.height == 480
    sys.stdout.buffer.write(bytes(bitmap.buffer))
"""], input=pdf("Lease agreement\nMonthly net rent CHF 1980\nBuilding insurance"), timeout=5)
    return (b"q 620 0 0 240 0 0 cm BI /W 1240 /H 480 /BPC 8 /CS /G /F /Fl ID\n"
            + zlib.compress(pixels) + b"\nEI Q")


LEASE = "Lease agreement\nUnit: A-02\nMonthly net rent: CHF 1960.00"


class PdfIntake(unittest.TestCase):
    def setUp(self):
        self.case = rust_access.Access()
        self.case.setUpClass()
        self.case.setUp()
        self.owner, self.pid = self.case.owner, self.case.pid
        self.support = self.owner.api("state")["settings"]["pdf"]
        if os.environ.get("HOUSEFILE_PDF_PYTHON"):
            self.assertTrue(self.support["enabled"], "Configured PDF worker failed its import probe.")

    def import_pdf(self, raw, status=200):
        return self.owner.change("upload", upload=("Agreement.PDF", raw), status=status)

    def test_rejects_bad_files_and_unavailable_handlers(self):
        contents = pdf(LEASE)
        self.import_pdf(b"Lease", status=400)
        self.import_pdf(b"%PDF-1.7\nmalformed\n%%EOF", status=400)
        self.import_pdf(contents + b"unexpected", status=400)
        self.import_pdf(pdf(*(["First"] * 101)), status=400)
        self.import_pdf(pdf(LEASE, ""), status=400)
        self.owner.change("upload", upload=("wrong.txt", contents), status=400)
        self.owner.change("upload", upload=("../invalid.pdf", contents), status=400)
        if not self.support["enabled"]:
            self.import_pdf(contents, status=400)
        self.assertEqual(self.owner.prop["docs"], [])
        self.assertEqual(self.owner.version, 1)

    def test_real_pdf_search_review_and_revocation(self):
        if not self.support["enabled"]:
            self.skipTest("PDF worker not installed")
        raw = pdf(LEASE, "Cornflower clause\nNotice in writing")
        limited = self.case.client("limited")
        limited.api(f"{self.pid}/upload", version=self.owner.version,
                    upload=("hidden.pdf", raw), status=403)
        did = self.import_pdf(raw)["id"]
        self.import_pdf(raw, status=400)
        info, = self.owner.prop["docs"]
        self.assertEqual(info["digest"], sha256(raw).hexdigest())
        self.assertEqual((info["category"], info["unit"], info["rent"], info["reviewed"]),
                         ("Lease", "A-02", "1960.00", False))
        path = f"{self.pid}/doc/{did}"
        pages = self.owner.api(path)["pages"]
        self.assertEqual(len(pages), 2)
        self.assertIn("Cornflower", pages[1])
        self.assertNotIn("Cornflower", json.dumps(self.owner.prop))
        encrypted = self.case.sql("""
            SELECT encode(original,'hex') FROM hf.documents
            WHERE tenant=:'tenant' AND id=:'did';
        """, did=did)
        self.assertNotIn(b"Cornflower", bytes.fromhex(encrypted))
        self.owner.change(f"doc/{did}", rust_access.REVIEW)
        self.assertTrue(self.owner.prop["docs"][0]["reviewed"])
        self.assertEqual(self.owner.api(path)["pages"], pages)
        limited.api(path, status=404)
        self.case.grant_document(did)
        status, disposition, original = limited.request(path + "?download=1")
        self.assertEqual(status, 200)
        self.assertIn(".pdf", disposition)
        self.assertEqual(original, raw)
        query, search = {"query": "Cornflower"}, f"{self.pid}/search"
        hit, = limited.api(search, query)["hits"]
        self.assertEqual((hit["doc_id"], hit["page"]), (did, 2))
        self.assertIn("Cornflower", hit["text"])
        self.case.sql("DELETE FROM hf.document_access WHERE tenant=:'tenant' AND subject='limited';")
        for uri in (path, path + "?download=1"):
            limited.api(uri, status=404)
        self.assertEqual(limited.api(search, query)["hits"], [])
        self.owner.change(f"doc/{did}", {"remove": True})
        self.assertEqual(self.owner.api(search, query)["hits"], [])
        self.assertNotIn("Cornflower", (Path(os.environ["HF_FIXTURES"]) / "server.log").read_text())

    def test_mixed_pdf_ocr_marks_physical_page_numbers(self):
        if "eng" not in self.support["ocr"]:
            self.skipTest("English Tesseract data not installed")
        raw = pdf("Cover page", image_only_page())
        did = self.import_pdf(raw)["id"]
        info = self.owner.api(f"{self.pid}/doc/{did}")
        self.assertEqual(info["ocr_pages"], [2])
        self.assertIn("insurance", info["pages"][1].lower())
        self.assertEqual(self.owner.api(f"{self.pid}/doc/{did}?download=1", download=True), raw)
        hits = self.owner.api(f"{self.pid}/search", {"query": "insurance"})["hits"]
        self.assertEqual([h["page"] for h in hits], [2])


if __name__ == "__main__":
    unittest.main()
