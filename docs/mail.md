# Import a saved email

An owner or a reviewer with full property access can open **Documents → Import email** in a local development session. Choose an exported `.eml` message containing fictional records. The importer reads one file at a time and sends no messages. A separate [optional bridge](#optional-imap-bridge) can stage files from a test mailbox.

## Walkthrough

1. Check the selected building. Choose a message and press **Preview email**. Verify the subject, sender, date and contents against the original. The sender and header values are unverified.
2. Select individual files. All checkboxes start clear. Select **Message and headers** only if everyone with full property access may read the body, quoted thread and addresses. The text copy includes the original message’s SHA-256 digest. Keep the original independently if provenance matters.
3. Choose **Import selected**. The normal document importer checks each file separately. A duplicate, unsupported document or concurrent edit can leave a partial import. Read the results and inspect **To review** before trying again.
4. Confirm each category, unit, amount and date against the source. The application opens the first imported file after a successful batch. An uploaded item remains unchecked until someone confirms it. Cancelling the document review leaves that item in the queue.

The message text copy and individual files count as separate documents. Annixe does not store the entire email container, link attachments to a conversation or validate sender identity. Selecting only a file omits the message and its headers from the document collection. A filename or the file itself might still reveal private information.

## Try a fictional message

Save this text as `deposit.eml`, preserving the blank lines. On the untouched sample property, choose only `deposit-note.txt`. Check whether the suggested unit and category fit the evidence before confirming anything.

```text
From: records@example.test
To: review@example.test
Subject: Deposit receipt for B-01
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="parts"

--parts
Content-Type: text/plain; charset=utf-8

For internal review. Keep this note separate from the receipt.
--parts
Content-Disposition: attachment; filename="deposit-note.txt"
Content-Type: text/plain; charset=utf-8

Deposit
Unit: B-01
The bank confirmed the deposit. Fictional training record.
--parts--
```

## What the preview accepts

| Item | Handling |
| --- | --- |
| Message | One `.eml` up to 1 MiB including transfer encoding. A sender header is required. Duplicate subject, sender, recipient, date or message ID headers cause rejection. |
| Body | First readable plain part, with an HTML text conversion as fallback. Each candidate is limited to 512 KiB of decoded UTF-8. The reader understands UTF-8, ASCII, ISO-8859-1, ISO-8859-15 and Windows-1252. |
| Formatting | The HTML reader extracts text. It never inserts the source HTML into the page. Links and external images are not fetched. Text order, spacing, visibility and quoted material can differ from the original. |
| Files | UTF-8 TXT and Markdown or a PDF with the expected signature and end marker. The [PDF reader](intelligence.md) must be enabled to import PDFs. Names may change to fit filename limits. The normal importer verifies each selected file. |
| Other parts | Nested emails, remote content, archives, pictures and unsupported files are not imported. No decryption or signature verification. The preview limits the MIME tree to 64 parts and eight nested levels, with at most 20 eligible files. |

## API and deployment

The [local launcher](../scripts/dev.sh) sets `HOUSEFILE_MAIL_PYTHON` to the absolute path of Python 3. The [Rust endpoint](../backend/src/api/mail.rs) starts a short-lived [standard-library worker](../backend/src/api/mail_worker.py) without the service environment. It uses [Python’s MIME parser](https://docs.python.org/3/library/email.parser.html) under CPU, time and output limits. Linux also applies an address-space limit. These controls do not provide a full OS sandbox. The HTTPS profile rejects the endpoint. Before handling third-party correspondence, isolate the worker from private files and the network, add malware scanning and define retention and access policies.

Send a multipart `POST /api/{pid}/mail` with a single `file` field and the [staff headers](rust-service.md#api-contract), including `If-Match`. The server checks property access and revision before and after parsing. Preview records an audit event and leaves the property revision unchanged. The response includes headers, text, a content digest, the HTML-conversion flag, a skipped-part count and eligible file bytes encoded as Base64. Treat the entire response as sensitive. The dashboard keeps it in memory during selection.

For each selected item, the browser uses `POST /api/{pid}/upload` with the current revision. Each accepted upload advances the revision. The stored file remains subject to existing sharing, search and download permissions. Use the [mail API tests](../tests/rust_mail.py) and [browser checks](../tests/workspace.cjs) on disposable data.

## Optional IMAP bridge

[The staging script](../scripts/mailbox.py) reads an explicitly approved folder on an IMAP server. Keep this feature disabled unless an operator has provisioned a dedicated test account and populated a review folder with fictional mail. Every eligible message in that folder counts as approved for local copying. The script has no access to the property API and makes no decision about filing.

Set the following environment variables in the operator’s private environment. Keep values out of shell history and the repository.

| Variable | Required value |
| --- | --- |
| `ANNIXE_MAILBOX_ENABLED` | `1` to opt in. Unset it after the test. |
| `ANNIXE_MAILBOX_HOST` | Fully qualified IMAP hostname without scheme or port. The script uses port 993 and TLS 1.2 or later with certificate and hostname verification. |
| `ANNIXE_MAILBOX_ACCOUNT` | The dedicated account name for XOAUTH2. |
| `ANNIXE_MAILBOX_FOLDER` | One explicit folder such as `Annixe Review`. The script rejects INBOX, wildcards and non-ASCII folder names. |
| `ANNIXE_MAILBOX_TOKEN_FILE` | Absolute path to an operator-owned, private regular file containing one short-lived OAuth access token. Use mode 0600 and keep it outside the staging folder. The bridge never refreshes it. |
| `ANNIXE_MAILBOX_STAGE` | Absolute path to a separate, existing directory owned by the operator, mode 0700. Use private encrypted storage outside any checkout or synchronised folder. |

Run `python3 -I -B scripts/mailbox.py` without arguments on macOS or Linux. Review the new files with **Documents → Import email** and check the destination property for each. Staged files contain complete, unencrypted messages and attachments, including parts that the UI omits. Control retention and deletion separately from the property database.

The bridge uses [Python’s IMAP client](https://docs.python.org/3/library/imaplib.html) with [XOAUTH2](https://developers.google.com/workspace/gmail/imap/xoauth2-protocol), read-only EXAMINE and [BODY.PEEK](https://www.rfc-editor.org/rfc/rfc9051.html#section-6.4.5) to avoid marking messages read. It never moves, deletes or sends mail. These client choices do not restrict the permissions a provider grants the token. Limit access at the provider.

Each run checks a folder of at most 500 messages, fetches up to ten undeleted messages of at most 1 MiB each, highest UID first, and stops at 100 directory entries. Each filename hashes the host, account, folder, UIDVALIDITY and UID. If a file is present, repeats skip it. Deleting the local file while leaving the message in the source folder makes it eligible again. A UIDVALIDITY change can also produce new copies. An interrupted run may leave earlier complete files in place.

Run `python3 -I -B tests/test_mailbox.py` to verify the bridge with [local test doubles](../tests/test_mailbox.py). These tests block network connections. No live provider, sign-in or token renewal was tested.
