# CHF journal interchange

Annixe reads and writes simple CHF postings. Each record has one date, reference, description, debit, credit and positive amount. Only the Banana file is ready for an accounting application's text import. SAP Business One, bexio and CashCtrl use individual API request bodies. Specialist ERPs use configurable CSV files. Annixe does not connect to or post entries in any accounting system.

Before using a file, verify the company, period, currency and account mapping in both systems. Use fictional entries for a test round trip. Reconcile counts and totals and review each direction before posting. A successful conversion says nothing about access rights, open periods, tax treatment or a supplier's acceptance of an entry.

## Supported formats

| Selection | Download | What to do with it |
| --- | --- | --- |
| SAP Business One | UTF-8 JSON | Pass each object separately to a reviewed Service Layer integration. |
| Banana Accounting | UTF-8 tab-separated text with XML column names | Choose the text file with column headers for generic transactions. |
| bexio | UTF-8 JSON | Pass each object separately to an integration for manual journal entries. |
| CashCtrl | UTF-8 text | Each line contains one URL-encoded form body for the journal API. |
| PSIpenta, Abacus, proALPHA, other ERP | UTF-8 CSV | Define columns, separator and accounts with the team responsible for the installation. |

The same formats work on the way back into Annixe. For API systems, use the individual request bodies or have the source integration prepare this exact subset from verified untaxed records. Full API responses may carry additional data. The reader rejects extra fields. Never remove a field that affects the accounting treatment to make a file pass. For multiple postings, Annixe uses a JSON array or one form per line as a staging convention. Split the batch before submitting individual requests.

### SAP Business One

The [Service Layer reference](https://help.sap.com/doc/056f69366b5345a386bb8149f1700c19/10.0/en-US/Service%20Layer%20API%20Reference.html) documents `POST /b1s/v2/JournalEntries`. Use the company's actual general ledger [AccountCode](https://help.sap.com/doc/089315d8d0f8475a9fc84fb919b501a3/10.0/en-US/SDKHelp/SAPbobsCOM~JournalEntries_Lines~AccountCode.html) of up to 15 characters, [Reference](https://help.sap.com/doc/089315d8d0f8475a9fc84fb919b501a3/10.0/en-US/SDKHelp/SAPbobsCOM~JournalEntries~Reference.html) of up to 100 characters and [Memo](https://help.sap.com/doc/089315d8d0f8475a9fc84fb919b501a3/10.0/en-US/SDKHelp/SAPbobsCOM~JournalEntries~Memo.html) of up to 50. The company's local currency must be CHF. Both lines must name an account and provide both amounts with zero on the unused side. Their order is immaterial.

```json
{"ReferenceDate":"2026-12-01","Reference":"T-1","Memo":"Monthly rent","JournalEntryLines":[{"AccountCode":"1020","Debit":1350.50,"Credit":0},{"AccountCode":"3200","Debit":0,"Credit":1350.50}]}
```

### Banana Accounting

Follow [Banana's import instructions](https://www.banana.ch/doc/en/node/3328) and [column specification](https://www.banana.ch/doc/en/node/9966). Use a single-currency CHF file. The six case-sensitive headers may appear in any order. Each tab separates fields. Enter one record per line with no thousands separator. Account codes retain leading zeros. Annixe limits the reference to 100 characters, description to 255 and accounts to 64. It rejects spreadsheet formula prefixes.

```text
Date	Doc	Description	AccountDebit	AccountCredit	Amount
2026-12-01	T-1	Monthly rent	1020	3200	1350.50
```

### bexio

See **Manual Entries → Create manual entry** in the [bexio API reference](https://docs.bexio.com/). Use `POST /3.0/accounting/manual_entries` for individual `manual_single_entry` objects. Look up the actual account IDs and the company's CHF currency ID. All three must be positive 32-bit integers. The example IDs below are illustrative. The adapter requires a CHF base currency, a factor of one, a reference up to 80 characters and a description up to 255.

```json
{"type":"manual_single_entry","date":"2026-12-01","reference_nr":"T-1","entries":[{"debit_account_id":77,"credit_account_id":139,"description":"Monthly rent","amount":1350.50,"currency_id":9,"currency_factor":1}]}
```

### CashCtrl

See **Journal → Create journal entry** in the [CashCtrl API reference](https://app.cashctrl.com/static/help/en/api/index.html). Each line carries the form parameters for a single `POST /api/v1/journal/create.json` request. The organisation's default currency must be CHF. Use internal numeric account IDs, a reference up to 100 characters and a title up to 250. Annixe accepts positive IDs up to 9,007,199,254,740,991. A plus in the form represents a space. Use `%2B` for a literal plus.

```text
dateAdded=2026-12-01&reference=T-1&title=Monthly+rent&debitId=77&creditId=139&amount=1350.50
```

### Specialist ERPs

Choose **Finance → Accounting → Import & export** and select an installation. Each property keeps separate mappings for `psipenta`, `abacus`, `proalpha` and `csv`. Use **Map accounts** to match the five local accounts to distinct external codes. Enter the six external column names in the order date, reference, description, debit, credit and CHF amount. Choose semicolon, comma or tab. Export uses that order. Import matches headers by name.

For example, a team might agree on this interchange file.

```csv
Datum;Beleg;Text;Soll;Haben;Betrag
2024-02-29;T-02;Stairwell cleaning;85;83;125.43
```

The example maps 6000 to 85 and 2000 to 83. Confirm the target company, chart, currency, fiscal period and any conversion logic before relying on a transfer. The CSV describes the handoff to a site-specific integration. It carries no vendor certification. In particular, a [PSIpenta/ERP](https://www.psi.de/loesungen/produkte/erp) installation needs an agreed interface, and [AbaConnect](https://downloads.abacus.ch/downloads/abaconnect/dokumentationen) requires a separate adapter if the target expects XML.

### Review a transfer

Choose a file, preview all rows and reconcile the displayed control total. A five-minute ticket binds approval to the file, format, property, owner and revision. A change to any of them requires another preview. The server checks the complete batch again before posting. Duplicate references fail even across different formats. A different reference for the same economic event still needs human review.

Use a consistent reference of at most 80 characters and description of at most 50 for transfers across every system. `ANX-` identifies generated ledger entries. Those entries cannot be reimported as adjustments. Use a clean test property for round trips with external references. The [integration tests](../tests/rust_accounting.py) exercise eight routes in both directions.

## Conversion checks

The [adapter](../backend/src/api/exchange.rs) limits a file to 1 MiB and 2,000 postings. The journal may enforce tighter limits. Each reference, description and account must fit on one line, with no surrounding whitespace. Dates use YYYY-MM-DD. Supported amounts range from CHF 0.01 through CHF 99,999,999.99. The reader accepts additional trailing decimal zeros and rejects fractions of a centime. It rejects identical accounts, splits, tax fields, foreign-currency fields and incomplete rows. An invalid row fails the entire conversion.

Run `cargo test --locked api::exchange::tests` to check the examples, both directions and rejected inputs. These are local format tests. Live accounting systems were outside their scope.
