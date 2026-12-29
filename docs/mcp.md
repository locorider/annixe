# Read-only tools for a local AI client

Annixe exposes four property summaries through the [Model Context Protocol](https://modelcontextprotocol.io/specification/2025-11-25/server/tools). The client starts `mcp/server.mjs` as a child process over [standard input and output](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#stdio). The process opens no listening port. It makes authenticated GET requests to the configured Annixe service on 127.0.0.1.

The client receives financial and occupancy figures for one property. Treat those figures as confidential. A host application can forward tool results to its model provider or keep them in conversation history. Check where the client sends data before connecting it. Use fictional records with the development service.

## Configure the client

Install Node.js 20 or later and run `npm ci --ignore-scripts` in the project directory. Start the [local service](rust-service.md). Open Workflows, select **Start** and choose **Daily via runner** to see the property ID at the end of the command. You can leave without saving. An authorised API client can also read `properties[].id` from `GET /api/state`.

Replace the example paths and property ID in this client configuration. Use the corresponding server settings if your client has its own configuration format.

```json
{
  "mcpServers": {
    "annixe": {
      "command": "node",
      "args": ["/absolute/path/to/annixe/mcp/server.mjs"],
      "env": {
        "ANNIXE_PROPERTY_ID": "123",
        "ANNIXE_PORT": "8742",
        "ANNIXE_TOKEN_FILE": "/private/path/to/annixe.token"
      }
    }
  }
}
```

- `ANNIXE_PROPERTY_ID` is one positive integer. The port defaults to 8742. The server accepts no URL, path or property override from a tool call.
- `ANNIXE_TOKEN_FILE` must be an absolute path to a regular file owned by the process user, with permissions `0600` and a single hard link. Keep it outside the repository in a private directory. Supply only the short-lived access token, without a Bearer prefix. The server reopens the file on every call, so the authorised token issuer can replace it before expiry. The Rust API verifies the token and checks permissions on every request.
- For the local fictional demo only, replace the entire `ANNIXE_TOKEN_FILE` entry with `"ANNIXE_DEV": "1"`. The process runs `scripts/dev.sh token` once at startup. Restart the client connection when the 15-minute demo token expires. Configuring both modes prevents startup.

## Available tools

Every tool takes an empty object. Each response includes the property version. If versions differ between calls, refresh the summaries before comparing them. Monetary values use integer CHF centimes.

| Tool | Result |
| --- | --- |
| `annixe_building` | Total, rented, vacant and unknown units on the server date |
| `annixe_finance` | Cash received, expenses and net cash flow over the past 365 days, plus outstanding and overdue charges |
| `annixe_forecast` | Monthly occupied rent, optional asking rent, projection period and [cash summaries](forecast.md) for the base case and saved plans in list order |
| `annixe_accounting` | Debit, credit and balance by account code, plus income, expense and result |

A useful first question is “Which month has the first projected shortfall in each saved plan?” Check the figures against Finance → Forecast. The client sees no plan names. The list order can change when an owner removes a plan.

The local bridge reads the corresponding API responses in memory. Output schemas restrict results to numbers, dates and fixed account codes. The bridge omits unit codes, household details, free text, document contents and credentials. It follows no redirects and stops a request after 10 seconds or 16 MiB. Reads still create audit entries. The underlying access token retains its own API permissions, so keep it out of client prompts, command arguments and logs.

Run `npm run test:workspace` to exercise the official [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/docs/server.md) client against the isolated demo. The checks cover all four summaries, strict arguments, token file permissions, redaction, property versions and a local redirect fixture.
