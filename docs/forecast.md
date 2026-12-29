# Twelve-month cash forecast

Owners can open **More → Finance → Forecast** to check how a change in rent, costs or the timing of works affects month-end cash. The first column in the chart represents the next full calendar month in UTC.

## Try the example property

Open **Rent sources**. The five occupied units contribute CHF 11,670 per month. C-01 has a rent roll entry but no confirmed occupancy. D-01 is vacant with an asking rent of CHF 3,450. The base case excludes both units.

Enter CHF 1,000 in opening cash, CHF 3,000 in monthly costs and 5% rent loss. Assume a new letting in month four and a single CHF 40,000 payment for works in month two. Select **Update forecast**.

| Month | Opening CHF | Rent before loss CHF | Loss CHF | Costs CHF | Works CHF | Net CHF | Closing CHF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1,000.00 | 11,670.00 | 583.50 | 3,000.00 | 0 | 8,086.50 | 9,086.50 |
| 2 | 9,086.50 | 11,670.00 | 583.50 | 3,000.00 | 40,000.00 | −31,913.50 | −22,827.00 |
| 3 | −22,827.00 | 11,670.00 | 583.50 | 3,000.00 | 0 | 8,086.50 | −14,740.50 |
| 4 | −14,740.50 | 15,120.00 | 756.00 | 3,000.00 | 0 | 11,364.00 | −3,376.50 |

Cash stays below zero from month two through month four and closes the year at CHF 87,535.50. Select a bar with the mouse or keyboard to inspect that month. The table lists every amount. Download CSV exports the displayed projection, including unsaved estimates after an update. Changing any input disables the download until you update again.

## How Annixe calculates each month

- Occupied rent uses the rent roll for units with a current tenancy. The forecast carries that rent forward for all 12 months, even after a lease ends. The page flags leases ending by the last projected month.
- **Let vacant units from** adds all confirmed vacant units with an asking rent from the selected month onward. Keep vacant adds nothing. The forecast ignores future contracts, partial months and unconfirmed units.
- Rent loss applies to occupied rent plus new lettings. Enter a percentage from 0 to 100 with up to two decimal places. Annixe rounds the loss to the nearest centime each month, rounding half a centime up.
- Net cash flow equals occupied rent plus new rent minus loss, monthly costs and the works payment. Closing cash equals opening cash plus net cash flow. Each closing balance becomes the next opening balance. A negative close indicates a shortfall. Monthly totals cannot show a temporary cash gap within the month.
- Enter CHF amounts with a decimal point and up to two decimal places. Only opening cash can be negative. Costs, works and starting cash come from your assumptions. The forecast reads no bank balances or ledger payments and creates no transactions.

## Saved plans and API

Save up to 30 plans per property. Use **Save as a new plan** to compare alternatives without overwriting an existing one. The server saves names and assumptions. Reopening a plan uses current occupancy, current roll amounts and the next 12 months. A payment in month two stays in month two as the calendar advances. Keep the CSV if you need a dated copy of the results.

The [staff API](rust-service.md#api-contract) requires owner access to `/api/{pid}/forecast`. GET returns `today`, `version`, `basis`, `initial` and `plans`. Send the same UTC date and property version with every POST, using `If-Match` for the version. If either changes, reload and check the assumptions before retrying.

```json
{
  "today": "2026-12-29",
  "input": {
    "op": "preview",
    "assumptions": {
      "opening": "1000", "costs": "3000", "loss_pct": "5",
      "fill_month": 4, "capex": "40000", "capex_month": 2
    }
  }
}
```

`preview` returns monthly rows in integer centimes. `export` returns those amounts in decimal CHF. `save` also takes a name and an optional existing plan ID. `remove` takes only the operation and ID inside `input`. Month numbers run from 1 to 12. Use `fill_month: 0` to leave units vacant. The audit log records reads, previews, exports and edits. Only saving and removing plans change the property version.
