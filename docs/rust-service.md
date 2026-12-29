# Annixe Rust service

The Rust service handles the handover review from import through owner export. The API and local dashboard run in one process. PostgreSQL stores encrypted property records and enforces access policies. Search runs locally. The development launcher can enable [reviewed drafts with Ollama](#optional-local-drafts).

## Local installation

Follow the [quick start](../README.md#start-the-rust-service). The launcher needs Bash, Cargo with Rust 1.96, a C build toolchain for AWS-LC, OpenSSL, Python 3, curl and PostgreSQL 15 or later. Check that `pg_config --bindir` points to a directory containing `initdb`, `pg_ctl`, `psql`, `pg_dump` and `pg_restore`. The development database listens only on a private Unix socket. It trusts local connections from accounts that can reach that socket. Never share the directory or connect this instance to a client database.

- `./scripts/dev.sh demo` adds Lindengasse 14 through the API only if the portfolio is empty. It creates a seven-unit plan, seven dated household records, four review flags, two repairs and an example ledger. Regular uploads always need review.
- `./scripts/dev.sh serve` opens the same register without adding examples. For a separate installation, set `HF_FIXTURES` to a new private absolute directory in both terminals. Set `HOUSEFILE_PORT` in the server terminal to change the port.
- `./scripts/dev.sh token` prints an owner token for local use. Never put it in a URL or share terminal output. Reloading or signing out clears the browser copy. Anyone who copied the token could reuse it until expiry or membership removal.
- If startup detects an incomplete installation, keep the original directory intact. Recover the matching database, data key and public and signing keys together. A fresh directory creates a separate register.

The first build can download dependencies. The launcher redirects service logs to `server.log` in the private directory and starts a new log each time. Use `GET /livez` to check the listener and `GET /readyz` to check database access, runtime privileges, row security, schema version and key fingerprint. Neither endpoint returns data.

## Access model

In the API and database, a tenant is an owner organisation. In the dashboard, **Tenants** lists households renting units. A household record grants no account access. Its display name in the property form has no effect on permissions. Staff requests use the signed tenant ID and subject. A [resident code](maintenance.md) delegates access to one current household in local development. Membership and grants come from PostgreSQL. A separate operator manages access through SQL. The HTTP account cannot create grants.

| Membership and scope | May read | May change |
| --- | --- | --- |
| Owner | All properties, ledgers and export formats in the organisation | Workflows, suppliers, building plans, finance, repair approvals, resident access and all review and tenancy actions |
| Reviewer with a full property grant | That property, including household names, contacts, repairs, originals and review history | Upload, review, manage follow-ups and repairs, save a baseline, add and edit tenancies |
| Viewer with a full property grant | Originals, review history and plan with unit status and no household fields | Nothing |
| Viewer or reviewer with a limited property grant | Property name and city, explicitly granted documents, their originals and search hits | Nothing |

Only owners can download a bulk export or remove a document. Anyone permitted to read content can retain a copy. A limited grant hides the register, owner and manager fields, tasks, revisions and history. Text within an authorised original may itself contain identifying details.

## Building plan

The dashboard opens **Building** for full property grants. The owner records each floor and left-to-right position. **Edit layout** saves several changes together, including swaps. **Add unit** works without a roll. Select **Edit unit** to set area in m², rooms, asking rent and a confirmed vacancy date. **Remove from plan** clears the placement and those fields. The unit stays in the directory if other current records still reference it. Unit codes link records across the property. Keep each code tied to the same physical unit.

The illustration shows the recorded levels in descending order. Floor 0 is ground. Width, windows, landscaping and terrace details are illustrative. The directory includes units without a floor so the app never infers one from a code. On wider buildings scroll horizontally to see the rest of a floor. Search by unit or current household. The separate diagram on **Overview** tracks checks in rent roll order.

| Status | Basis |
| --- | --- |
| Rented | A tenancy covers the current UTC date, including its last day. A later tenancy permanently supersedes a previous vacancy. |
| Vacant | An owner entered a vacancy date after the most recent tenancy ended. A future tenancy can coexist with a vacancy until its start. |
| Unknown | No current tenancy or confirmed vacancy exists. A roll entry alone cannot establish the household. |

The total comes from the manager’s roll. A vacant unit can still appear there if the roll needs updating. The apartment then shows the asking rent separately. The rent bars share a scale within the property. **Lease ends** highlights dates from today through day 90. **Ledger** opens the owner’s recorded charges and payments. The plan never generates transactions.

On a fresh demo, D-01 is vacant and C-01 is unknown. For an original unedited version 0.3 sample, start the updated server and run `python3 scripts/example.py --add-example-building` once in another terminal. It checks the single property, revision 34, original files, reviews, roll, household records, follow-up and empty plan before adding fictional records. Each write checks the revision. If interrupted, inspect the partial sample before making corrections. The script refuses to repeat the update.

## Tenant directory

Open **Tenants** to fetch the directory. The service stores tenancies in the encrypted register and checks the property grant and role for every directory request. A property can have up to 10,000 tenancies. The dashboard classifies each record against the UTC calendar date returned by the service. The last day counts as part of the tenancy. Two households cannot overlap on the same unit. Add a separate record when a household changes units.

A tenancy belongs to a unit code on the plan or the roll. If a unit leaves both, its records remain. You can still set a last day. Editing or removing a tenancy revokes its resident code. Reusing a unit code for another physical unit would mix their histories. Verify identifiers before replacing a roll. Tenancy entries do not establish occupancy, party roles, lease validity or notice requirements.

The general snapshot, register answers, search index and exports omit directory fields. Files and free-text notes may contain the same details independently. Removing a tenancy leaves unit files, audit events and backup copies in place.

For an older, unedited Lindengasse demo, start the updated server and run `python3 scripts/example.py --add-example-tenancies` once in a second terminal. It checks revision 27, the original roll, files, reviews, follow-up and empty directory. It then creates the example building, repairs and finance entries. Each insert commits separately. If interrupted, review the directory before making corrections. The normal launcher skips every nonempty portfolio.

## Optional local drafts

**Ask Annixe** calculates four register answers without calling a model. These use the current review, the saved baseline and open follow-ups. A free-text search ranks permitted document passages, including unchecked originals. It does not search tenant contacts.

This section covers document search. [Workflow connections](connectors.md) use independent settings and can also route unit codes to external systems.

Generative drafting is off by default. To test on a controlled development machine, install a local GGUF model and [disable cloud features on the Ollama service](https://docs.ollama.com/faq). Restart Ollama with `OLLAMA_NO_CLOUD=1`. With the existing Annixe server stopped, use a model tag that matches the installation. For example, with a local copy of `llama3.2:3b`, run the following command.

```sh
OLLAMA_NO_CLOUD=1 HOUSEFILE_OLLAMA_MODEL=llama3.2:3b ./scripts/dev.sh demo
```

Run a document search, select **Draft with local AI**, inspect the question and every passage, then choose **Generate locally**. Cancelling the preview sends no draft request. The model sees the question and up to six numbered passages. A short file may fit in one passage. Confirm that the content is appropriate for that process. Annixe checks citation numbers and completeness of the model response. Check the meaning of each claim yourself. The assistant cannot send messages or commit edits.

The development adapter connects only to `127.0.0.1:11434`, without proxies, retries or redirects. It requires the [Ollama status endpoint](https://github.com/ollama/ollama/blob/main/api/client.go) to report cloud disabled and [model metadata](https://docs.ollama.com/api-reference/show-model-details) to identify a local GGUF. Older servers may fail these checks. The adapter allows one draft at a time with an 18-second timeout. The HTTPS profile disables generation. Annixe has no cloud fallback.

The service checks the full ordered passage list against a fresh search, commits an audit event and releases the database transaction before calling Ollama. It checks access, property revision and passages again before returning a draft. Changes can suppress a response but cannot recall data already sent. Restrict host access, check Ollama logging and retention, and verify network isolation independently. See the [readiness review](security.md).

## API contract

Use `Authorization: Bearer <access-token>` and `X-Housefile: 1` for every staff API request. The host must match the configured origin. If supplied, Origin must match exactly and Sec-Fetch-Site must be same-origin. Send JSON except for uploads. The [workflow tests](../tests/rust_api.py) include complete requests.

| Method and path | Input or result |
| --- | --- |
| GET `/api/state` | Portfolio summaries, current role, token expiry and the first property in `properties`. Add `?property_id=<id>` to load one selected register. |
| POST `/api/portfolio` | Send `ids` with 1–6 distinct property IDs. All require full access. Returns ordered `summaries` with `id`, `units`, `flagged`, `monthly_chf` and `open_tasks`. A property without a roll has zero units. Treat its rent as unknown. |
| POST `/api/properties` | Required strings `name`, `city`, `owner`, `manager` and optional CSV string `roll`. Returns `id`. |
| POST `/api/{pid}/roll` | Replace the roll using the [CSV header](../samples/rent-roll.csv) in `roll`. Existing files and tasks remain. |
| POST `/api/{pid}/upload` | One multipart field named `file`. Returns the new document ID. |
| GET `/api/{pid}/doc/{did}` | Text pages. Add `?download=1` for the original bytes. |
| POST `/api/{pid}/doc/{did}` | Confirm `category`, `unit`, monthly CHF `rent` as a decimal string and optional ISO `date`. Send only `{"remove":true}` to delete. |
| GET `/api/{pid}/plan` | Returns `today`, `version` and `units`. A null plan means the floor is unknown. Only owners and full reviewers receive the current and next household names, dates and IDs. |
| POST `/api/{pid}/plan` | Owner only. Send `units` with `unit`, integer `level` (−20 to 250), integer `position` (1–2,000) and optional strings `area`, `rooms`, `asking` and `vacant_since`. Each supplied unit replaces its placement. Put codes to remove in `remove`. Up to 2,000 placements per plan. |
| GET or POST `/api/{pid}/maintenance` | [Repairs, quotes and sharing](maintenance.md) for owners and full reviewers. Only the owner can approve quotes or manage access. |
| POST `/api/resident` | Local code and sequence protocol for one household, outside the staff token flow. Unavailable on HTTPS. |
| GET or POST `/api/{pid}/workflows` | Owners can list, test, preview, save and run [workflows](workflows.md) and inspect the connection catalog. |
| GET or POST `/api/{pid}/services` | Owner-only [suppliers, contracts and service visits](services.md). |
| POST `/api/{pid}/mail` | Local-only [email preview](mail.md). Send multipart field `file` and the current revision. |
| GET or POST `/api/{pid}/finance` | Owner-only [ledger and scenarios](finance.md). |
| GET or POST `/api/{pid}/forecast` | Owners can preview, save and export [12-month cash forecasts](forecast.md). |
| GET or POST `/api/{pid}/accounting` | Owners can post and reverse [journal entries](finance.md#property-accounts), check invoices, close periods and [exchange files](exchange.md). |
| GET `/api/{pid}/audit` | Owners can filter and export [audit events](events.md) by actor and activity. |
| GET `/api/{pid}/tenancies` | Returns `tenancies` and the numeric property `version` for owners and full reviewers. |
| POST `/api/{pid}/tenancies` | Send `unit`, `name`, `email`, `phone`, `start`, `end`. Use ISO dates and empty strings for missing contact fields or last day. Include `id` for edits. Owners may send only `{"id":123,"remove":true}` to remove a record. |
| POST `/api/{pid}/tasks` | Create with `title`, `assignee`, `due` and optional `unit`. Close or reopen with `id`, `done` and a nonempty `note`. The latest note replaces the previous one. |
| POST `/api/{pid}/baseline` | Send `{}` to replace the last saved comparison. |
| POST `/api/{pid}/search` | Send `query` of up to 500 characters. Returns at most six passages with document and page references. |
| POST `/api/{pid}/draft` | Send the same `query`, the exact `settings.local_model` as `model` and `sources` as ordered `[doc_id, page, text]` arrays copied from the reviewed search results. Returns `answer` with bracketed citations. |
| GET `/api/{pid}/export/{kind}` | `roll` and `report` return CSV. `record` returns JSON with up to 200 recent changes and a `history_truncated` flag. Originals stay on the server. |

For each property mutation after creation, send the current numeric revision in `If-Match`. Each committed edit advances it by one. A connection run uses a separate commit to record its delivery result. On HTTP 409, fetch the property again and review concurrent changes. If a response is lost or times out, read the current state before retrying. A lost response can follow a successful commit.

A missing or invalid token returns 401. Insufficient privileges return 403. Requests for invisible records return 404. Invalid inputs can return 400, 413, 415 or 422. A 429 indicates a request or concurrency limit. Capture the response’s `X-Request-Id` when investigating failures.

## Processing limits

The service accepts UTF-8 TXT, Markdown and [optional PDF](intelligence.md) up to 1 MiB and 100 readable pages per file. Form feeds separate plain-text pages. A property accepts up to 2,000 documents and 16 MiB of encrypted document data, including PDF extractions and encryption overhead. Each roll accepts 1–2,000 units in up to 300,000 characters. A property can hold 2,000 follow-ups. HTTP bodies are limited to 1,250,000 bytes. Portfolio comparisons accept up to 2,048 bytes and draft requests up to 65,536 bytes.

The classifier suggests fields from English, German and French text. Confirm the amount, unit and relevant date against the source. Rent comparison uses integer centimes. Conflicting copies or an unexpected adjustment block automatic selection. Removing a file removes it from live search. Baselines, audit records, backups and exports can retain information.

Search ranks terms and multilingual concepts in memory after PostgreSQL has applied document permissions. It scans permitted originals per request. The service allows two simultaneous search or inspection jobs, eight database connections and 24 active request handlers. Each process limits authenticated subjects to 240 request units per minute. Searches, portfolio comparisons and drafts each cost 12 units. The process also caps requests reaching token checks at 2,400 per minute. Measure latency and memory with representative portfolios before increasing these limits.

## Private API deployment

The release binary binds to `127.0.0.1`. Put an HTTPS reverse proxy on the same host and preserve the public Host header. Restrict probes to the operations network. Enforce connection, header, body and request limits at the proxy. Disable request body and credential logging. The HTTPS profile exposes only the API and health probes. A customer application must obtain a valid access token from its identity provider.

Configure the service with the following variables.

| Variable | Required value |
| --- | --- |
| `HOUSEFILE_ORIGIN` | Exact HTTPS origin with no path or trailing slash |
| `HOUSEFILE_PORT` | Optional loopback port, default 8742 |
| `HOUSEFILE_ISSUER`, `HOUSEFILE_AUDIENCE` | Exact HTTPS issuer and API audience. The development issuer is reserved for loopback testing. |
| `HOUSEFILE_PUBLIC_KEY_FILE` | One trusted RSA public PEM. Replace and restart in coordination with the issuer. |
| `HOUSEFILE_DATA_KEY_FILE` | File with exactly 32 random bytes from the deployment secret store |
| `HOUSEFILE_DATABASE_URL_FILE` | File with the restricted PostgreSQL connection URL. Use an access-controlled Unix socket or TCP with `sslmode=verify-full` and a trusted CA. Only development reads `HOUSEFILE_DATABASE_URL` directly. |

Use RS256 access tokens with `typ=at+jwt`, matching `iss` and `aud`, stable `sub`, nonzero UUID `tenant_id`, `iat`, `exp` and an `amr` array containing `mfa`. Lifetime must be at most 900 seconds. The verifier checks `nbf` when present. Synchronise clocks. The provider must bind the tenant and MFA claims to its own records. The API ignores token roles. It trusts one issuer per installation. Reconcile every subject mapping before replacing that issuer.

On a dedicated database, create a login named `housefile_api` with no elevated privileges, role memberships or schema ownership. Use a separate migration identity with permission to create the `hf` schema. Provision authentication through the database administrator. Never use the development trust configuration. Apply the [initial migration](../backend/migrations/001_housefile.sql) once in a transaction with the key fingerprint and first owner. In the following example, psql already connects to the new database as the migration identity. Supply the approved tenant UUID, subject and hexadecimal SHA-256 fingerprint of the binary key through the indicated variables.

```sh
psql -X -1 -v ON_ERROR_STOP=1 -v tenant="$TENANT" -v subject="$SUBJECT" \
  -v fingerprint="$KEY_SHA256" -f backend/migrations/001_housefile.sql -f - <<'SQL'
INSERT INTO hf.installation VALUES (1, decode(:'fingerprint','hex'));
INSERT INTO hf.members VALUES (:'tenant', :'subject', 'owner');
SQL
```

Install [migration 002](events.md#upgrade-an-existing-database) with the same migration identity. Readiness requires the event table and its enabled audit trigger even when Kafka is off. The development launcher applies both migrations automatically.

For a limited viewer, use the following statements in an approved operator session. Set the psql variables to the viewer’s identity and existing record IDs. A full grant uses `true` and needs no document rows. Removing a membership cascades to its grants. Review the resulting entries in `hf.access_history`.

```sql
BEGIN;
INSERT INTO hf.members VALUES (:'tenant', :'viewer', 'viewer');
INSERT INTO hf.property_access VALUES (:'tenant', :'pid', :'viewer', false);
INSERT INTO hf.document_access VALUES (:'tenant', :'pid', :'did', :'viewer');
COMMIT;
```

Run the [readiness checks](security.md) in the target environment before any client trial. No hosted identity provider, reverse proxy or managed key service ships with this repository.
