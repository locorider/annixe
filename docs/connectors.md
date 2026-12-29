# Workflow connections

An owner can send matching unit codes to a service desk or request a draft from a model. The server administrator chooses destinations for each workspace. The browser selects a destination by ID. Endpoints and credentials stay on the server.

## Configure a connection

Give the Rust process a JSON array in `HOUSEFILE_CONNECTORS`, then restart the process. This example uses the local development workspace and fictional routes.

```json
[
  {
    "tenant": "10000000-0000-4000-8000-000000000001",
    "id": "service",
    "label": "Service desk",
    "provider": "webhook",
    "url": "https://desk.example.com/events",
    "bearer": "DESK"
  },
  {
    "tenant": "10000000-0000-4000-8000-000000000001",
    "id": "writer",
    "label": "AI writer",
    "provider": "openai",
    "url": "https://models.example.com/v1/chat/completions",
    "model": "approved-model",
    "bearer": "WRITER"
  },
  {
    "tenant": "10000000-0000-4000-8000-000000000001",
    "id": "local",
    "label": "Local assistant",
    "provider": "ollama",
    "url": "http://127.0.0.1:11434/api/chat",
    "model": "installed-model:local"
  }
]
```

Use unique IDs per workspace. Each ID can contain up to 40 lowercase ASCII letters, digits, hyphens or underscores. Use a label that clearly identifies the recipient. The process accepts at most 64 entries and 64 KiB of configuration. Invalid JSON disables the catalogue. Duplicate IDs disable the affected workspace’s connections.

For HTTPS destinations set `HOUSEFILE_ALLOW_REMOTE_CONNECTORS=1`. Inject `HOUSEFILE_CONNECTOR_DESK_TOKEN` and `HOUSEFILE_CONNECTOR_WRITER_TOKEN` from your secret manager. The `bearer` field gives the middle part of the variable name. A missing credential hides that connection. Keep secrets out of configuration URLs, source control and shell history. Rotate credentials by restarting the server with replacement values. Existing previews then expire.

Use the exact HTTPS URL on port 443 with a public DNS name and no query, fragment or credentials. The client pins checked IPv4 addresses for each request and disables redirects, proxies and retries. Restrict network egress separately. See [OWASP guidance on server-side requests](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

In local development, HTTP connections must use `127.0.0.1` on another port above 1023. Check whether a local gateway forwards requests elsewhere. For native [Ollama chat](https://docs.ollama.com/api/chat), [disable cloud features](https://docs.ollama.com/faq) and install a local GGUF model. Annixe checks the server and model before sharing any unit codes. An [OpenAI-compatible endpoint](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) must accept non-streaming chat with `max_completion_tokens`.

## Review delivery

Add a single connection as the last action in a manual workflow. Preview the unit codes and destination. Unit identifiers can reveal sensitive facts, particularly when paired with an overdue rent rule. Verify the recipient before approving the run. Empty results and previews send nothing.

This example shows the six fields sent to a webhook. The AI adapter uses the same fields as its user message with a fixed instruction for the selected purpose. A run can match up to 200 units.

```json
{"rule":"lease_end","scope":"rented","days":30,"as_of":"2026-12-29","units":["A-02"],"purpose":"review"}
```

Annixe sends an `Idempotency-Key` header with each delivery. Deduplicate requests at the receiver. An HTTP 2xx response confirms acceptance only. Check subsequent processing there. AI responses appear as drafts for human review. The adapter rejects tool calls, incomplete responses and drafts over 2,000 characters.

An interrupted run can leave local follow-ups saved and delivery unresolved. Check the receiver before marking the run reviewed. A fresh run uses a new key and may repeat earlier work.

## Test without a provider

Run `./scripts/dev.sh test` for the API checks. For browser coverage, install the project’s Playwright dependencies, then run `HOUSEFILE_BROWSER_TEST=1 python3 -B tests/connector_fixture.py ./scripts/dev.sh test`. The fixture creates temporary loopback destinations for two AI protocols, an accepting webhook and an unavailable webhook. It uses synthetic records and keeps the calls in memory.
