# Owner finances

Select a property and open **More → Finance**. The ledger records rent charges, payments and paid operating expenses in CHF. Only owners in the property's organisation can open or change it. Use fictional data.

## Try a partial payment

In the Lindengasse 14 example, select **Unpaid**. Unit A-02 has a CHF 1,960 charge and a CHF 1,700 payment. Select the charge and choose **Record payment**. The form proposes the CHF 260 balance. Enter a smaller amount, the date received and a new bank reference to record a partial payment. Open the original charge again to see the allocations.

1. Use **Add charge** for each confirmed rent amount and due date. Choose a unit on the rent roll or physical plan. Use a unique reference for each active entry of the same type. Asking rents, document discrepancies and tenancy records have no effect on balances.
2. Record each receipt against one charge. For a receipt covering several charges, create one payment per allocation with distinct reference suffixes. Overpayments and unallocated credits are unsupported.
3. Record paid operating expenses against the building or a unit. A contractor quote or approval does not post a payment. Match the reference to a supporting record and keep personal details out of the description.
4. To correct an entry, open it, select **Void entry**, record the reason and add the replacement. Voided entries remain visible. Void active payments before voiding their charge.

## Read the totals

The property totals always cover the whole building. Unit and activity filters affect only the ledger rows.

- **Due through today** adds the unpaid portions of charges due on or before the current UTC date. **Overdue** includes only those due before today. The unpaid list also shows upcoming charges. No grace periods or late fees apply.
- **Net cash flow** subtracts recorded operating expenses from rent received over the last 365 days including today. The bars use the same scale. Unpaid charges stay out of cash flow.
- **Cash yield** divides that cash flow by the dated property value you enter and displays the result as a percentage. Updating the valuation replaces the previous one. Without a valuation and a cash movement, the display shows a dash. The calculation uses only recorded transactions, even if the ledger covers part of a year.
- **Renovation scenarios** are saved assumptions. Monthly change equals added rent plus expense savings less new costs. Upfront cost plus rent lost during the work is the amount to recover. Simple payback includes the work period and rounds up to the next whole month. A zero or negative monthly change has no payback. Five-year net applies the monthly change to the remaining months of a 60-month period and deducts the cost and lost rent. The calculation excludes discounting, taxes and financing. Changes to scenarios leave the ledger untouched.

## API

Use the [authenticated Rust API](rust-service.md#api-contract). `GET /api/{pid}/finance` returns the current property version, unit codes, ledger, valuation, scenarios and calculated totals. Amounts ending in `_cents` are integer centimes. `yield_pct` is a decimal string or null. A charge's `date` is its due date. The other dates identify a receipt, payment or valuation.

Send one JSON object per `POST /api/{pid}/finance` with the current property revision in `If-Match`. Successful writes return `id` and the new `version`. Use decimal strings such as `1850` or `1850.50`. Supply up to eight digits before the decimal point and up to two after it. Charges, payments, expenses, valuations and renovation budgets must be positive. Other monthly scenario inputs may be zero. Use ISO dates. Actual payments, expenses and valuations cannot be future-dated.

| `kind` | Other fields |
| --- | --- |
| `charge` | `unit`, `date`, `amount`, `reference` |
| `payment` | `charge_id`, `date`, `amount`, `reference`. The payment inherits the original unit, even after a roll change. |
| `expense` | `unit`, `date`, `amount`, `reference`. Use an empty string for the whole property. |
| `void` | `id`, `reason` |
| `valuation` | `date`, `amount`, `reference` |
| `scenario` | `title`, `budget`, `months` as an integer from 0 to 60, `lost_rent` per month during work, `added_rent`, `savings` and `extra_cost` per month after completion. Include `id` to edit. |
| `remove_scenario` | `id` |

Each property can hold up to 10,000 ledger entries including voids and 50 scenarios. References, reasons and project names accept up to 120 characters. The encrypted property register stores these details. General property responses and review exports omit the ledger. Review history may show the action, object number and revision. The service audits reads and writes. See the [finance tests](../tests/rust_finance.py) for examples.

## Property accounts

Open **Finance → Accounting**. The trial balance shows cumulative debit and credit activity through today. Operating result equals rental income less operating costs. It can differ from cash flow. For example, a charge for CHF 1,960 and receipt of CHF 1,700 leave CHF 260 receivable, while rental income includes the full charge.

| Activity | Debit | Credit |
| --- | --- | --- |
| Rent due | 1100 Rent receivable | 3200 Rental income |
| Receipt | 1020 Bank | 1100 Rent receivable |
| Paid operating expense | 6000 Operating costs | 1020 Bank |
| Supplier invoice | 6000 Operating costs | 2000 Suppliers payable |
| Settlement of an existing payable | 2000 Suppliers payable | 1020 Bank |

Ledger postings appear automatically once dated and active. An advance receipt can leave a credit in receivables before the charge falls due. Voids remove the original from the active journal. Keep an exported snapshot and reconcile any voids with earlier transfers. Annixe never recalls entries in another system.

**Book invoice** matches one reviewed invoice document to one completed service visit. Confirm the reference, date and actual amount. Explain any difference from the recorded visit cost. Annixe keeps the invoice digest, visit reference, expected cost and explanation. It rejects reuse of an active invoice or visit. Post settlement through **New entry** using the last row above. Recording a second operating expense would double the cost.

**New entry** also handles adjustments. Manual and imported entries affect the accounts only. Open a posting and select **Reverse entry** to retain the original and add the opposite posting with a reason. A reversal can occur once, on or after the original date. Correct ledger activity in the ledger.

**Close period** permanently locks ledger and journal dates through the selected day for this property. Check totals, retain a copy of the journal and reconcile exports first. The owner can move the cutoff forward. Later corrections must use an open date.

The five-account chart is a limited CHF management journal. It excludes VAT calculations, payroll, automatic bank reconciliation, statutory statements and multi-currency accounting. Agree the treatment of adjustments and tax with the responsible accountant.

### Accounting API

Use `GET /api/{pid}/accounting` for balances, ledger postings, journal records, completed visits and mappings. Send `POST` commands with the current `If-Match` revision. All money inputs are decimal strings and outputs use integer centimes. Each property accepts up to 10,000 additional postings including reversals.

| Operation | Inputs |
| --- | --- |
| `post` | `day`, `reference`, `description`, `debit`, `credit`, `amount` and optional `invoice` with `document_id`, `contract_id`, `scheduled` and `reason` |
| `reverse` | Original record `id`, `day` and `reason` |
| `close` | Inclusive `through` date |
| `map` | `format` and `mapping` with `accounts` keyed by local code, plus `chf_id` for bexio or `columns` and `delimiter` for mapped CSV |
| `preview` | `format` and UTF-8 `text` for [journal exchange](exchange.md). Returns proposed rows, totals and a ticket. |
| `import` | The same file text and format with the preview `ticket`. A successful import returns a batch ID. |
| `export` | `format` and inclusive `from` and `through` dates. Returns an attachment. |

See [integration tests](../tests/rust_accounting.py) for working requests and rejected inputs.
