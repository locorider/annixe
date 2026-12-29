# Annixe

Select an apartment, trace a discrepancy to the underlying records and assign the next action. Annixe brings the building plan, leases, payments, repairs and service contracts into one property workspace.

**Try the interactive demo** from the website link in this repository’s About section. Select A-02 and follow the rent difference. The adjustment exceeds the rent roll by CHF 60. A separate payment left CHF 260 outstanding. Annixe gives these two problems different workflows.

![A four-floor fictional property with apartment A-02 selected](docs/images/building.png)

## Explore the application

| Question | Where to look |
| --- | --- |
| Who lives here? | [Building and Tenants](docs/rust-service.md#building-plan) show current and upcoming households, confirmed vacancies, missing occupancy data, rents and lease ends. |
| Which records support the rent? | [Documents](docs/intelligence.md) compares leases and amendments. [Import email](docs/mail.md) previews messages and attachments, including files from the optional read-only IMAP bridge. |
| Who is handling the repair? | [Maintenance](docs/maintenance.md) tracks quotes and approvals. A resident can see linked repairs and individually shared documents. |
| When is the cleaner due? | [Services](docs/services.md) tracks suppliers, recurring visits, supporting documents, costs and renewal dates. |
| What has been paid? | [Finance](docs/finance.md) separates expected rent, receipts, overdue balances, expenses and scenarios. |
| What happens next? | [Workflows](docs/workflows.md) previews the matching units before a run. [Connections](docs/connectors.md) supports JSON webhooks, OpenAI-compatible chat and local Ollama. |

![Workflow editor with the lease renewal condition selected](docs/images/workflows.png)

The [usability study](docs/usability-study.md) compares eleven platforms and describes 22 scenarios, the browser walkthrough, corrections and a participant study plan. No participant research results are claimed.

## Start the Rust service

**Use fictional data only.** GitHub Pages serves a browser simulation. The local development application runs Rust, PostgreSQL and a development token issuer. See [installation and API](docs/rust-service.md) for prerequisites and [security readiness](docs/security.md) for remaining work. The project has no SOC 2 report.

From a checkout on macOS or Linux, install Rust 1.96, a C build toolchain, PostgreSQL server and client tools, Python 3, Bash, OpenSSL and curl. Ensure `pg_config` is on your path. Run as a regular user.

```sh
./scripts/dev.sh demo
```

Keep that terminal open. Visit [the local application](http://127.0.0.1:8742/) and run `./scripts/dev.sh token` in a second terminal in the same directory. Paste the short-lived development token into the sign-in form. Keep it out of URLs and logs.

The launcher creates the example only in an empty installation. Stop it with Control-C. Existing installations retain the original Housefile database directory, internal identifiers and environment variables. For a previous example see the [one-time building update](docs/rust-service.md#building-plan). [Enable PDF extraction and OCR](docs/intelligence.md#enable-pdf-and-ocr) separately.

## Verify the build

The UI tests need Node.js 20 or newer. The authenticated tests start an isolated PostgreSQL cluster and local connector stand-ins. They never use a real AI account or send email.

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
npm ci --ignore-scripts
npx --no-install playwright install chromium
npm test
python3 -I -B tests/test_mailbox.py
npm run test:workspace
```

## Licensing

[Noncommercial use only](LICENSE). Before using Annixe commercially, contact the repository owner through **Issues → New issue → Commercial licensing request** and obtain a separate written license. Requests are public. Keep customer information, contact details and confidential terms out of the issue.
