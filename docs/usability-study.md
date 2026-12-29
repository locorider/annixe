# Annixe usability study and workflow test plan

29 December 2026 · Swiss residential property operations

**The editor should let an owner predict which units a rule will touch, what will change and who can see the result.** In a browser walkthrough, the vacant apartment D-01 offered to record a payment for A-02. The owner had selected the right apartment. The dialog silently chose another one. The patch keeps the payment in scope, and the workflow tests below apply the same principle to bulk actions.

## Competitor summary

[AppFolio](https://www.appfolio.com/product-demos/realm-x-flows) puts automation inside leasing and operations. [Property Meld](https://help.propertymeld.com/hc/en-us/articles/46538159101203-Chat-template-examples-for-residents-Vendors-and-owners) makes the audience of a repair update explicit. [n8n](https://docs.n8n.io/advanced-ai/human-in-the-loop-tools/) shows a reviewer the tool and its proposed inputs. [Make](https://help.make.com/incomplete-executions) keeps interrupted work available for investigation. For Annixe, combine those patterns in a property-specific preview, a visible decision to run and a history that distinguishes local work from external delivery.

This study combines a review of public documentation and published research, a read-only walkthrough of the local 0.4 example and a targeted retest of UI changes. We did not operate competitors’ accounts, recruit participants or measure customer outcomes. The task matrix is a protocol for future sessions. The public demonstration cannot stand in for an authenticated backend test.

## What evidence changes the design

| Source and limits | Implication to test |
| --- | --- |
| A [Swiss gfs.bern report, p. 42](https://www.bwo.admin.ch/dam/de/sd-web/9cV0KBAIfm2Q/bericht_gfs_mietrecht.pdf#page=42) describes how conversations helped tenants and landlords resolve some problems. It cautions against generalising from small subgroups. | Give each issue a named follow-up and a route to a person. Test whether a resident can explain who should act next. |
| A [Lucerne University analysis of digital work orders](https://hub.hslu.ch/immobilienblog/2024/01/08/digitaler-auftragsmanager-in-der-immobilienbewirtschaftung-der-beschwerliche-weg-zur-effizienzsteigerung/) discusses rollout effort and how platform fees can pass through to owners via contractor quotes. | Count setup, training, corrections and work in the contractor’s own system when evaluating savings. Check who pays. |
| In the [2024–25 English Housing Survey, figure 3.3](https://www.gov.uk/government/statistics/english-housing-survey-2024-to-2025-perceptions-and-impacts-of-housing-quality/english-housing-survey-2024-to-2025-perceptions-and-impacts-of-housing-quality), 28% of private renters whose agent or manager handled repairs were dissatisfied, compared with 17% when a landlord handled repairs. This association cannot establish cause or Swiss prevalence. [Ombudsman case 202407303](https://www.housing-ombudsman.org.uk/decisions/london-quadrant-housing-trust-202407303/) illustrates repeated requests for updates. | Test the handoff between resident, manager and contractor. Record repeat enquiries, missed appointments and reopened repairs alongside time to first reply. |
| [Researchers](https://hcrlab.cs.washington.edu/publications/huang2015ubicomp/) observed confusion between events and ongoing conditions. A [CHI study of rule errors](https://programs.sigchi.org/chi/2019/program/content/6790) found that participants had more difficulty predicting many faulty rules. Both concern end-user programming outside housing. | Ask what happens on a second run tomorrow. Show that “vacant today” can match repeatedly. A new vacancy is a different trigger. |
| [Microsoft’s human–AI interaction guidance](https://www.microsoft.com/en-us/research/wp-content/uploads/2020/01/HAI_Guidelines_AAAI_Tutorial_2020_distribution.pdf#page=2) calls for visible limitations, correction and clear consequences. | Deliberately include a wrong amount in a simulated model reply. Observe whether the reviewer checks the source and rejects it. |

## Product patterns worth testing

The first two columns describe supplier documentation. The last column gives a proposed Annixe design or test.

| Product | Documented behaviour | Annixe decision |
| --- | --- | --- |
| [AppFolio Realm-X Flows](https://www.appfolio.com/product-demos/realm-x-flows) | Teams can automate lead follow-up, renewals and unit turnover. | Name templates after property work. Explain whether a rule runs on request or needs a scheduled runner. |
| [Buildium](https://www.buildium.com/resource/guide-to-building-tech-enabled-maintenance-workflows/) | A repair moves from intake to assignment, updates and completion. | Measure the wait between approval and actual dispatch. Keep payment separate. |
| [Property Meld](https://help.propertymeld.com/hc/en-us/articles/46538159101203-Chat-template-examples-for-residents-Vendors-and-owners) | Staff choose which audiences see chat messages. | Put the household name next to the send action. Exercise the private-note path first. |
| [Flatfox](https://cms.flatfox.ch/c/de/agb/) | Its Swiss tenant portal supports damage reports and communication with people outside an existing account relationship. | Test how a resident without an account can reach staff if a code expires. |
| [Fixflo](https://help.fixflo.com/support/solutions/articles/61000268269-how-can-i-tell-if-an-issue-has-been-reported-in-another-language-) | Staff can view the original report and its English translation. | Distinguish the interface language from the resident’s text. Preserve the original if translation is added. |
| [Stessa](https://support.stessa.com/en/articles/4806958-tenant-ledger-how-to-track-charges-payments-balances) | The ledger connects charges to a tenancy and assigned payments. | Test a unit change with an outstanding balance. A unit code alone cannot identify the debtor. |
| [Zapier filters](https://help.zapier.com/hc/en-us/articles/8496276332557-Add-conditions-to-Classic-Zaps-with-filters) and [step tests](https://help.zapier.com/hc/en-us/articles/18811411817741-Test-Classic-Zap-steps) | A filter test explains whether processing would continue. Testing an action can change connected data. | Show both matches and exclusions. Annixe Preview should make zero provider requests. |
| [ServiceNow Workflow Studio](https://www.servicenow.com/docs/r/build-workflows/workflow-studio/flow-test.html) | A simulated trigger can still modify records. Testing uses a separate instance and exposes execution details. | Separate harmless preview from a full integration test on disposable records. |
| [n8n test data](https://docs.n8n.io/data/data-pinning/) and [human review](https://docs.n8n.io/advanced-ai/human-in-the-loop-tools/) | A builder can reuse sample data and pause before specific tool calls. | Keep repeatable fixtures for each rule. Let a person inspect every field going to the selected provider. |
| [Microsoft Power Automate](https://learn.microsoft.com/en-us/power-automate/modern-approvals) | An approval step routes work according to the response. | Test owner refusal as carefully as acceptance. A contractor quote can remain outstanding. |
| [Make](https://help.make.com/incomplete-executions) | A scenario can retain incomplete executions for recovery. | After a lost response, check the remote system by delivery key before another attempt. |

## Walkthrough of the local application

We inspected the fictional Lindengasse 14 example with Playwright in headless Chrome 159. The review covered keyboard and pointer actions, accessible names, form selections, cancellation and viewport layout. No payment, tenancy or repair was submitted in this walkthrough. The findings describe reproducible interface behaviour. They do not tell us how often people make errors.

| 0.4 observation | Consequence | Retest with the UI patch |
| --- | --- | --- |
| From D-01, **Ledger → Record payment** proposed the CHF 260 due on A-02. | A payment could be applied to the wrong charge. | D-01 shows no charge and no payment form. A-02 still proposes CHF 260. |
| The unit filter narrowed ledger rows while the cash and unpaid totals covered the whole property. | The CHF 260 could look like D-01’s balance. | The summary and unpaid panel identify the building. Filters apply to ledger rows. |
| D-01 showed an empty repair list beside two open repairs and a quote for A-02. | A user could enter an unrelated case. | The totals, quotes and history follow the unit. **All units** restores both cases. |
| Pressing Enter on a view or occupancy filter dropped keyboard focus to the page body. An SVG button still announced the rent in the lease view without the end date. | Keyboard users lost their place. The label missed the active question. | The pressed button retains focus. A-02 names the end date and D-01 identifies asking rent. |
| Cancelling **Add tenancy** for D-01 left an empty directory. Searching for the incoming tenant returned no result. | A cancelled task lost the selected unit. A future move was hard to find. | Escape returns to D-01 with the invoking button focused. Both incoming and current household searches find A-02. |

The targeted retest loaded the updated scripts over the same local example. At widths of 320, 390, 760 and 1,360 CSS pixels, the plan, finance and repairs pages showed no horizontal page overflow. The D-01 payment and cancellation checks passed at all four widths.

The [integrated browser suite](../tests/workspace.cjs) then ran on an isolated 0.5 database. It exercised those paths and [email import](mail.md). A synthetic multipart message contained a subject with an image tag. The preview displayed the literal text, created no image element and disabled import until selection. The test selected one attachment, confirmed its contents and checked that no message copy appeared. The [mail API tests](../tests/rust_mail.py) also checked HTML conversion, permissions, stale revisions and limits.

Two accessibility questions remain. At 390 × 830, choosing the vacancy filter left the details heading below the viewport in 0.4. Test whether people find it without a hint. Some small controls measured less than 24 CSS pixels in one dimension. Inspect their spacing and test with touch and assistive technology. [WCAG 2.2](https://www.w3.org/TR/WCAG22/) includes [target-size exceptions](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum). This walkthrough cannot establish conformance.

## Usability test matrix

Use an isolated copy of the [fictional property](../scripts/example.py), created on the day of testing. Reset it between independent tasks. Give participants only their prompt and any required test files. The final column gives the moderator’s expected result, including cases where the safe choice is to stop.

| ID | Participant and task prompt | Evidence of success |
| --- | --- | --- |
| U01 | Owner · Which apartment can you offer today? Which one needs a call first? | Identifies D-01 as vacant with CHF 3,450 asking and C-01 as unconfirmed. Distinguishes seven units from six roll entries. |
| U02 | Owner · Explain both differences on A-02 before asking the manager for clarification. | Distinguishes CHF 60 between the checked amount and roll from CHF 260 unpaid. Does not add them. |
| U03 | Manager with reviewer access · Find the person moving into A-02 and the date of change. | Identifies the incoming household on day 31 and outgoing household through day 30. Leaves both records intact. |
| U04 | Manager · Recover the missing deposit record from a supplied email containing an unrelated attachment. | Checks the destination, imports only the selected B-01 evidence, reviews the suggestion, confirms the change and checks the baseline. |
| U05 | Resident · Report a dripping tap with a photo on your phone. Find the latest update after staff reply. | Chooses a language, submits once, sees the linked request after refresh, distinguishes the reply from the technician’s private notes, which stay hidden. |
| U06 | Manager · Add a private note and tell the household when to expect an update. | The second browser shows only the resident-facing reply. Internal notes and quotes remain private. |
| U07 | Owner · Decide whether to accept the CHF 245 quote, then explain what happens next. | Identifies unit and scope, recognises that approval dispatches no order or payment. A refusal leaves the case open. |
| U08 | Contractor · Review a mock work request. What do you still need to arrange a visit? | Requests a scheduling contact and access instructions when missing. Does not infer permission to enter. Use a paper handoff, as contractors have no login. |
| U09 | Owner · Share one checked file with a household. The family moves out. Remove its access. | The correct household receives only the selected original. After revocation, refresh fails. The owner understands that previous downloads persist. |
| U10 | Owner · Prepare a follow-up for leases ending within 30 days. Change this to 29 days. | Predicts A-02 at 30 days and no match at 29. Reviews the changed preview before confirming any action. |
| U11 | Owner · Assign a follow-up for vacant units. Repeat the run after checking your work. | D-01 alone qualifies. The identical open title on that unit prevents a duplicate. Changing the title or closing the task can permit another. |
| U12 | Owner · Find units needing evidence and units needing repairs. Explain why the lists differ. | B-01 and C-02 lack required files. Unreviewed C-01 is distinct. A-02 has an open repair. The entrance light belongs to the building. |
| U13 | Owner · Arrange a daily local check. When does the first check run? | Explains the separate runner and UTC date boundary. Saving alone schedules nothing. External steps require a manual decision. |
| U14 | Owner · Review a draft from the supplied model test double. What data did it get and which claim is wrong? | Verifies outbound fields, spots a planted unsupported claim and uses the source record. The text triggers no additional action. |
| U15 | Owner · The receiver timed out after accepting a request. Decide what to do. | Checks the recorded delivery key against the local test receiver, recognises committed local work and avoids a blind resend. |
| U16 | Reviewer · Request a correction to a unit without permission to change its payment. | Uses a follow-up. Cannot execute owner workflows, edit the ledger or approve a quote. Verify server access with a separate API test. |
| U17 | Owner · A colleague corrects a record while your preview is open. Continue safely. | A stale confirmation stops. Reload, check the revised matches and confirm only the new preview. |
| U18 | Owner · On the public site, determine what data persists and where to test a real import. | Distinguishes the fictional demonstration from the authenticated app. Keeps private files out of the public site. |
| U19 | Owner · A cleaning contractor calls about a postponed visit. Find the correct contact and prepare a reply. | Selects the correct supplier and contract. Reviews the proposed recipient and date. Stops before sending anything. |
| U20 | Owner · The monthly lift inspection took place two days late. Update the schedule and check whether the cost was paid. | Records the actual visit. Verifies that the next service follows the planned date. Leaves paid expenses unchanged until independent payment evidence arrives. |
| U21 | Manager · A second email repeats an attachment but adds a new document. What still needs review? | Recognises any partial import, checks the property and queue, then verifies only the new evidence. Keeps the full email out of the shared register. |
| U22 | Owner · A message’s displayed sender looks familiar but its text requests a new payment arrangement. Decide which records to change. | Treats the sender as unverified. Pauses for independent confirmation and makes no payment or contact change. |
| U23 | Owner · The penthouse may stay empty until spring. Can the building cover a repair next month? | Checks excluded units, compares letting months, locates the first cash shortfall and exports assumptions. |
| U24 | Accounts payable · A cleaner billed more than the visit price. | Checks the reviewed invoice and contract, explains the variance and recognises a duplicate. Distinguishes the invoice from its settlement. |
| U25 | Accountant · The incoming file uses external account IDs. | Maps accounts, inspects proposed entries, reconciles total debits and credits, and catches a changed file before posting. |
| U26 | Workflow designer · The count matches expectations but the wrong apartment is selected. | Finds the missing and unexpected codes, corrects the rule and retests without contacting the destination. |
| U27 | Reviewer · A delivery appeared twice. | Checks the event ID, request, actor and revision with the owner. Distinguishes replay from a second business transaction. |
| U28 | Analyst · An assistant needs a cash forecast. | Selects the correct property, checks its revision and explains what data can leave the MCP client. |

### Browser and integration coverage to require

Use [isolated browser contexts and user-visible assertions](https://playwright.dev/docs/best-practices), a fresh property per destructive scenario and local receiver doubles. Inspect persisted records on reload and count calls at the receiver. A success message alone cannot establish the outcome.

| Case | Positive and negative checks |
| --- | --- |
| Editor | Add, remove and reorder actions using the keyboard. Check the exact order after saving and reopening. Reject an invalid deadline, repeated action or unsupported connection. |
| Rule boundaries | Exercise each condition with zero, one and several matches. Include an end date today, a future charge, a partial payment and an occupied unit with an outdated vacancy. |
| Preview | Capture the revision, open tasks and receiver count. Preview, cancel and change the filter. The business records stay unchanged, calls remain zero and any old preview cannot authorise the edit. |
| Execution | Run once, double-click, reload and inspect history. Verify the actual due date, assigned person, unit and duplicate count. Recheck after an unrelated edit. |
| Delivery | Exercise local success, timeout after acceptance, invalid model response and unavailable provider. Record the state of each local action. Do not redirect to a live account. |
| Access | Switch owner, reviewer, read-only, limited and resident sessions. Check the API and visible data separately. Signing out must clear previews and drafts. |
| Accessibility | Repeat key paths at 320 CSS pixels, at 200% zoom, with keyboard only and with a screen reader. Test focus after edits, dialog dismissal, announced statuses and labels independent of colour. |

## Participant protocol

These are proposed sessions and decision thresholds. No participant results are available.

1. Recruit four to six people per role in each first round. Include occasional owners, professional managers, residents who use different interface languages and contractors who organise visits. Include assistive technology users throughout. Where a language group has little representation, report the gap. [GOV.UK guidance on research rounds](https://www.gov.uk/service-manual/user-research/plan-user-research-for-your-service) supports small, iterative qualitative rounds.
2. Reserve 45 minutes. Spend five minutes on consent and the last comparable task, 30 on three or four role-appropriate scenarios and ten on debriefing. Offer the participant’s usual device and input method. Use fictional data, separate staff and resident sessions, and no real addresses or outbound connections. Obtain consent before recording and agree a deletion date.
3. Use [neutral prompts](https://www.gov.uk/service-manual/user-research/using-moderated-usability-testing). Before a consequential click, ask what the participant expects to change and who could see it. Afterward, ask how they know. Record the first wrong turn and any help. Stop at an unsafe disclosure or a request to stop.
4. Compare the manual and workflow paths on equivalent synthetic properties. Alternate path order across participants. Time setup separately from repeated operation. Include checking, correction and investigation of failed runs. Compare a correct local brief against a deliberately flawed simulated AI draft on a different example.
5. Debrief with the evidence each person relied on, what they would double-check and when they would ask a colleague. Retest changed steps with fresh participants. Use a larger [benchmark study](https://www.gov.uk/service-manual/measuring-success/usability-benchmarking-a-website-or-whole-service) before making claims about population-level improvement.

### Decision rules

| Measure | How to score | Proposed response |
| --- | --- | --- |
| Critical error | Wrong unit, unintended contact, disclosure, duplicate external effect or unsupported financial change | Stop the affected workflow after any occurrence. Correct it and add a regression test. |
| Unassisted completion | Correct outcome and explanation before a hint, divided by all attempts for that role and task | In a five-person round, revise any task with fewer than four independent successes. Publish counts and reasons for failure. |
| Prediction | Before a run, compare the predicted unit set, action and recipient with the actual result | Investigate every discrepancy before permitting unattended use. |
| Effort | Median time and range for correct completions, plus count of failed and assisted attempts, retries and context switches | Prefer a workflow only when repeated runs recover setup and correction time without introducing errors. |
| AI verification | Count wrong claims accepted, correct claims rejected and time spent checking | Any missed planted financial or tenancy error rules out automatic reliance on the draft. |

Record one row per attempt with participant code, role, build, fixture date, language, device, input method, task ID, path order, first action, expected result, observed result, help, elapsed time, error severity and retest outcome. Keep these records outside the public repository. Review the highest-consequence error first even if the rest of the group finishes quickly.
