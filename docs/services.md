# Suppliers and service contracts

Open **More → Services** as a property owner. Use fictional details for the demo. The directory belongs to the selected building.

## Schedule a cleaning visit

1. Select **Add supplier**. Enter the company name and choose **Cleaning**. A contact person, email and telephone number are optional.
2. Select **Add contract**. Choose the supplier and enter a title, frequency, cost per visit in CHF and next service date. If the agreement has a renewal deadline, enter it separately. You can link a document already in this property.
3. Open **Due soon** for overdue visits and deadlines through the next 30 days. **Renewals** shows only renewal deadlines in that range. A visit and a renewal on the same date count separately. Search by contract title, supplier, category or contact details.
4. Open the contract and select **Log service** when the work is complete. Enter the actual visit date and optional notes. The history retains the planned date, supplier name and agreed cost for each visit. Enter paid invoices separately in [Finance](finance.md).
5. Select **Prepare email** for a supplier with an email address. Review the subject, recipient and message. **Open mail app** passes the draft to your device’s email handler. You decide whether to send it there. Annixe sends no email and keeps no copy of this draft.

![Weekly cleaning and renewal calendar](images/services.png)

## Check the schedule

Each completed visit advances the schedule one interval from its planned date. A delayed visit may leave the next date overdue. Edit the contract to reschedule a missed visit. Monthly, quarterly and yearly schedules keep the original day when a month is shorter. For example, a monthly visit on 31 January 2027 moves to 28 February, then 31 March.

A one-time visit clears the next service date. Logging service leaves the renewal date unchanged. Edit the renewal date after you review the agreement. The directory provides a due list without sending reminders or renewing contracts automatically.

If a linked file is removed, the contract shows **File missing**. Edit it to choose a replacement or save without a document to clear the link. Reassign contracts before deleting a supplier. Removing a contract deletes its visit history. Its supplier and document remain.

## API

Use the [authenticated Rust API](rust-service.md#api-contract). The encrypted property register holds these records. Access requires the owner role and full property access. The service audits reads and writes.

`GET /api/{pid}/services` returns suppliers, contracts with visit history, the current UTC date, the date 30 days ahead, due events, property version and `missing_documents`. That list contains contract IDs whose linked file is unavailable.

Send one JSON object to `POST /api/{pid}/services` with the current revision in `If-Match`. Successful updates return `id` and the new `version`.

| `op` | Fields |
| --- | --- |
| `supplier` | `name`, `category`, `contact`, `email`, `phone`. Include `id` to edit. |
| `contract` | `supplier_id`, `title`, `interval`, `cost` as a decimal CHF string, `next`, `renewal` and `document_id` or null. Include `id` to edit. |
| `complete` | Contract `id`, visit `date` and `note` up to 300 characters. Each visit must follow the previous visit and be no later than today. |
| `remove_supplier`, `remove_contract` | `id` of the record to remove. |

Use ISO dates and empty strings for optional text or dates. Frequencies are `once`, `weekly`, `fortnightly`, `monthly`, `quarterly` and `yearly`. Only `once` allows an empty next date. Each property supports 300 suppliers, 500 contracts and 2,000 visits with a maximum of 500 visits per contract.

See the [API checks](../tests/rust_services.py) and [browser checks](../tests/services.cjs) for complete examples.
