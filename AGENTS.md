# Working on Annixe

## Plan and track work on GitHub

1. Check the repository’s open issues and milestones before changing the product. Reuse an issue when its scope matches. Otherwise open one per independently verifiable outcome. Link dependencies and describe what a user should be able to do, the boundaries and the checks that prove it.
2. Assign each issue to a milestone with a clear release or pilot goal. Keep operational qualification separate from implementation. Set a due date only when the team has agreed to it.
3. Record scope changes, decisions and blockers in the issue. Reference issue numbers in the related commits and pull requests. Keep unrelated changes separate.
4. Before closing an issue, link the reviewed revision, list the checks that ran and state any limitations. For a published feature, verify the deployed version and link it. Leave unmet criteria open. Link any distinct follow-up to its own issue and milestone.
5. Review the milestone after delivery. Close it when every included outcome is verified. Report the milestone and any open follow-ups to the requester.

Use the authorised GitHub account for this repository. If tracker access is unavailable, keep a local list of proposed issues and continue any authorised implementation work. Tracking a task does not authorise a push, release or message to a third party.

## Verify the change

- Follow the [build checks](README.md#verify-the-build). Use the disposable database for integration tests. Cover access denial, invalid input, failed transactions and stale revisions as well as success.
- For workflows, test the exact expected units, skipped tasks and output fields. Verify a test cannot send data or create a task. Use local connector fixtures and test approved execution separately.
- For finance, reconcile debit and credit totals in centimes and test both transfer directions. Distinguish file conversion from acceptance by a vendor installation.
- For the audit stream, test rollback, concurrent access, replay, tenant isolation and duplicate delivery. Check restore compatibility after migrations.
- For interface changes, exercise the main task with a keyboard, on a narrow screen and in a desktop browser. Check the public build under a project subpath as well as the canonical site.

## Protect private information

This repository and its issue tracker are public. Use synthetic examples and redact screenshots, logs and test evidence. Keep credentials, local paths, personal information, customer names and private infrastructure out of issues, commits and demo assets. Preserve the noncommercial license and route commercial enquiries through the licensing issue template.
