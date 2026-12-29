# Document review and local PDF import

Use **Documents → Compare amendments** to put a lease and rent adjustment side by side. Annixe compares monthly amounts only after a reviewer confirms both. Select a page number to check an excerpt against the extracted text. Use **Download original** to inspect signatures, dates, handwriting and formatting. If more than one lease or adjustment exists, choose the pair to inspect. Selecting a pair does not resolve the conflict in the register.

In the fictional Lindengasse example, A-02 has a CHF 1,860 lease, a CHF 2,020 amendment and a CHF 1,960 roll entry. The amendment is CHF 160 above the lease and CHF 60 above the roll. Those figures alone cannot tell you which rent applies or whether anyone owes money.

A line marked “Only here” has no matching line in the other extraction after whitespace normalisation. The preview shows up to six lines per file and favours rent and effective-date wording. It omits difference labels on long documents that exceed its line limit. A reflowed paragraph or OCR error can look like a change. Check the full documents before acting.

**Report → Handover brief** uses the selected property’s roll, reviewed records, document requirements, dates and open follow-ups. Rent coverage is the sum of the roll entries with a checked amount available for comparison. Upward and downward differences appear separately. Missing evidence links to the unit. A reviewer with access only to selected files cannot see the brief or compare the property’s records.

Both features work with AI off. Select **Search this unit** to search the files you can access. For [optional local drafts](rust-service.md#optional-local-drafts), check the exact question and passages before sending them to Ollama. Extracted text may contain names and other identifying details.

## Enable PDF and OCR

The Rust service embeds a [Python worker](../backend/src/api/documents/pdf_worker.py). From the project root, create a separate environment for PDFium with Python 3 on macOS or Linux.

```sh
python3 -m venv .local/pdf
.local/pdf/bin/python -I -m pip install --only-binary=:all: pypdfium2==5.16.1
```

The development launcher uses `.local/pdf/bin/python` when present. For another installation, set `HOUSEFILE_PDF_PYTHON` to the absolute path of a trusted Python interpreter with the pinned package. Annixe checks the worker on the first register request and keeps the result until restart. Leave the variable unset and the local environment absent to disable PDF uploads. Existing extracted text remains available in either case.

For image-only pages, install Tesseract in `/usr/bin`, `/opt/homebrew/bin` or `/usr/local/bin`. To install English, German, French and Italian data only in this project, run the following command after creating the Python environment.

```sh
HOUSEFILE_HOME="$PWD/.local/pdf" ./ocr-languages.sh
```

The [language installer](../ocr-languages.sh) downloads four files and checks each SHA-256 digest before installation. The worker looks for `tessdata` under its Python environment first. If that directory is absent, it uses Tesseract’s default data directory. Restart Annixe after making changes and open **Add documents** to see which languages it detected. The installer needs network access. PDF extraction and OCR use local files.

The worker uses OCR only on pages without alphanumeric text. A scan with a machine-readable page number or a poor hidden text layer can still lose important details. The reader labels OCR pages. Annixe rejects the entire upload if a page remains unreadable. Split the document or prepare a searchable copy if processing fails.

## Limits and data handling

- Files must fit within 1 MiB and contain at most 100 pages. Extracted text also has a 1 MiB limit. The property’s 16 MiB document budget includes encrypted source bytes, PDF text, OCR page labels and framing.
- OCR renders each scanned page at 2.5 pixels per PDF point, up to eight million pixels and 12,000 pixels on either axis. Each OCR operation has up to eight seconds within the worker’s overall deadline. The Rust service stops a worker after 18 seconds.
- The service verifies access and the property revision before extraction. It releases the database connection during parsing and rechecks both before saving. Each import starts unchecked. The original file determines the digest and duplicate check.
- Source bytes and extracted text share one authenticated encrypted record. A file permission applies to both. Downloads return only the original. Search reads the stored extraction after database permission filtering. Removing the file deletes both from live storage. Previous downloads, backups and audit references have separate lifetimes.
- Reviewing or deleting a file withdraws existing resident shares for that file. Check the intended household before sharing it again.

## Before any client trial

Use fictional data only. The native parser and OCR engine run in child processes with stripped environments, pipe input and bounded output. The worker limits CPU time, file writes and open descriptors. Linux also limits its address space to 768 MiB. The macOS worker has no equivalent hard memory cap. Neither configuration provides a complete security sandbox. A compromised parser could use the service account’s filesystem and network permissions.

For untrusted client PDFs, move parsing into an independently isolated worker with no network access, no service credentials, strict process and memory limits, and a quarantine and malware inspection policy. Verify parser updates, representative multilingual scans and failure recovery in that environment. Treat downloaded originals as untrusted files.

Run `./scripts/dev.sh test` with the PDF environment installed to exercise [PDF import, exact downloads, reviewed fields, search and access revocation](../tests/rust_intelligence.py). The mixed-page OCR test also requires English Tesseract data. If the dependencies are absent, the suite skips those positive cases and still tests rejected input.
