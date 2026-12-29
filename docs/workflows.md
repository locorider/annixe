# Workflow editor

Open **More → Workflows** as the property owner. Each workflow belongs to the selected property. Start with a template or select **New workflow**. Pick a step on the diagram to edit it. The same controls work with the keyboard. Changes stay in the editor until you save. Switching properties, workflows or pages discards unsaved edits.

## Try a run

1. Choose **Rent reconciliation** and preview the matches. In the sample property, A-02 has a CHF 60 difference between its reviewed adjustment and rent roll. **Back to editor** leaves the register unchanged.
2. Choose **Unpaid rent**. The same unit now qualifies for a different reason. A recorded charge of CHF 1,960 has a payment of CHF 1,700 and a past due date.
3. Open the follow-up step. Change the assignee or deadline. Use **Move up** or **Move down** to change when the brief runs. A brief after the follow-up includes the counts.
4. Select **Save workflow** to reuse it. Preview again, then choose **Run workflow** to create the follow-up. A manual run also works without saving the definition. Find the result under **Run history**.
5. Preview once more. The editor skips any open follow-up with the same title and unit. Closing that item allows a new one on the next run if the condition still holds.

![Saved workflow and unit matching](images/workflows.png)

## Conditions and actions

Each check uses the current property inventory. The occupancy filter narrows matches. For instance, applying **Rented** to **Confirmed vacancy** yields zero results. Dates use UTC.

| Condition | When a unit qualifies |
| --- | --- |
| Lease ending | The current tenancy ends today or within the specified number of days, inclusive. |
| Confirmed vacancy | The owner recorded a vacancy and no current tenancy supersedes it. |
| Unconfirmed occupancy | Neither a current tenancy nor a confirmed vacancy establishes its status. |
| Overdue rent | At least one active charge has a positive balance after payments and a due date before today. |
| Open repair | The unit has at least one repair that is still open. |
| Rent discrepancy | The rent roll and verified document disagree. |
| Missing documents | At least one required item is absent in the unit review. |

A workflow can create assigned follow-ups, record a local summary and finish with one approved [webhook or AI request](connectors.md). External steps receive the selected unit codes, condition, window, scope, date and purpose. They receive no documents, amounts, task notes or household names. The model response is text for review and cannot run another step. A webhook receiver must handle the delivery key and verify subsequent processing.

## Daily checks

Select **Start → Daily via runner** and save the definition. On the development host, run the command shown in the editor or schedule it once per day from the repository directory. Replace `PROPERTY_ID` with the numeric ID shown there.

```sh
./scripts/daily.py PROPERTY_ID
```

This command uses the development launcher’s local test identity. It checks each saved daily workflow once per UTC date, even when no units match. It never calls a connector. A manual preview and run remains available. The application does not install a scheduler or start a background worker. Use an independently authorised service identity and monitoring before scheduling production work.

## HTTP and recovery

Use the [staff API headers](rust-service.md#api-contract) on `/api/{pid}/workflows`. GET returns `version`, `today`, `saved`, `runs` and the configured connection list. POST requires `If-Match` for every operation, including preview.

```json
{
  "op": "preview",
  "recipe": {
    "name": "Lease renewals",
    "daily": false,
    "rule": "lease_end",
    "days": 60,
    "scope": "all",
    "steps": [
      {"type": "task", "title": "Review expiring lease", "assignee": "Operations", "due": 7},
      {"type": "brief"}
    ]
  }
}
```

- `preview` reads the current matches and creates an audit entry. It makes no business changes or provider calls. Check `run`, `tasks` and `payload`.
- `run` needs the same `recipe` and the `ticket` returned by preview. The ticket expires after five minutes. A change of account, property version, UTC date, definition, matching units or destination invalidates the approval.
- `save` takes a recipe and, for edits, the saved ID. `remove` and `daily` take an ID. Removing a workflow leaves existing tasks and results intact.
- Local work and the pending delivery record commit together before an external request. If a result is missing, inspect run history and the destination’s receipt. Check the delivery key before using `acknowledge` with a run ID. The server blocks another delivery to the same connection for that property until an unresolved result is reviewed. Wait at least 30 seconds for a pending call. A new manual run gets a new key.

A property can hold 50 definitions, 40 recent runs and 2,000 follow-ups. Each run can match up to 200 units. Resolve pending deliveries before history fills up. A run records up to three distinct steps. Each deadline and lease window ranges from 0 to 365 days.
