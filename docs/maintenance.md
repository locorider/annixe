# Maintenance and the resident portal

Use fictional records only. Open **Maintenance** in the Rust application to see open repairs, due dates, contractor assignments, quotes and recent activity. The local resident portal is a prototype on the same computer. It sends no email, SMS, work orders or payments.

## Try a repair

1. An owner or full reviewer selects **New repair**. Choose the building, a unit or a named household. The first two choices keep the case internal. Choosing a household makes the initial description and photo available to that tenancy once the owner issues a code.
2. Select **Assign repair** and enter a responsible person or contractor and a due date. Add a contractor and a total in CHF for each quote. Compare the amounts before choosing one.
3. The owner can approve one quote. This records a decision in Annixe. The team still needs to arrange the work and enter actual costs separately. Approval is required to close any case that has quotes.
4. Add an **Internal note** for the management team or **Reply to resident** for a linked current household. On completion, record the resolution. Reopening the repair requires a reason. Both updates are visible to the linked household. The history preserves original messages and timestamps in UTC.

## Try resident access

1. As owner, choose **Resident access**, select a current household and issue a code. The application displays it once. Keep it private. Anyone with that code can use that household’s portal until access expires or you revoke it.
2. To share a file, choose **Manage shared files**. Inspect the original for information about other households before sharing. The recipient can download the entire original. Only reviewed files for the same unit are eligible. Sharing is per document and tenancy.
3. In a second browser tab, open Annixe and select **Resident portal** from the sign-in page. Select English, German, French or Italian and paste the code. The controls change language. Messages remain in the author’s language.
4. Report a repair with an optional photo, revisit a linked case or reply to an open request. Use **Refresh** to fetch updates. The owner and resident can see each other’s posts when they refresh.
5. Withdraw one document to block further downloads. Editing or deleting a shared file automatically withdraws it. Revoking access blocks subsequent portal requests. Replacing a code invalidates the old one and clears file permissions. A change to the tenancy also invalidates its code. A new occupant needs a separate tenancy record.

The resident can see the unit, linked case titles, status, household messages, management replies, completion and reopening updates, shared photos and individually released files. Other households, internal notes, assignees, deadlines, quotes and the rent register stay out of the portal. A case retains its original tenancy ID. Never repurpose a household record for another occupant.

## Access and storage

The owner and full reviewers use the usual signed access token for `GET /api/{pid}/maintenance` and `POST /api/{pid}/maintenance`. Only owners can approve quotes, manage invitations and share files. Changes use the current property revision in `If-Match`. Read-only and document-only users cannot access maintenance.

The local service accepts `POST /api/resident` with the invitation in an `Authorization: Resident` header. The API only accepts viewing, downloading one shared file, creating a linked request or replying to one. It derives the property and household from an encrypted invitation. The register retains a hash, expiry, permitted file IDs and a household submission counter. The server checks the issuing owner’s current membership, the grant, its expiry and the tenancy dates on every request. The code expires after seven days or at the end of the final tenancy day in UTC, whichever comes first. A repeated submission counter cannot commit twice. A resident edit advances the same property revision as a staff edit. Refresh if another person has changed the property.

An invitation delegates access through the issuing owner’s database membership. Audit rows record that owner as the authorising account and identify resident actions separately. The system cannot prove which person held a code. Revocation cannot recall previous downloads, screenshots or data already displayed. An in-flight request may complete against its earlier snapshot. Revoked invitations and pending deletions need review after a database restore.

The encrypted register contains repairs and photos. The browser converts a JPEG or PNG of up to 5 MB into RGB pixels at a maximum of 320 pixels per side and 76,800 pixels total. The service validates the raster dimensions and byte count. The original and embedded metadata are discarded. Retain originals separately if the work requires evidence. Each property currently allows 1,000 cases, up to 20 quotes per case and 6 MiB for maintenance data including images. The portal accepts new cases while the household has fewer than 25 open repairs. Resident submissions stop at 5 MiB across the property so staff have room for updates. General review exports omit maintenance content. Keep a protected database backup.

The HTTPS profile disables invitation creation and the resident portal. Before a hosted pilot, replace bearer codes with individual resident identity, verify tenancy changes independently, implement delivery and retention controls for photos and messages and validate audit attribution with the operator. See the [readiness review](security.md) and [isolated API tests](../tests/rust_maintenance.py).
