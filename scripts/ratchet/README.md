# no-copies ratchet (temporary, founder approval 23 Dec 2026, option B)

Write Once / single source of truth is NOT relaxed. The provider has a measured set of existing duplicates of marketplace files; the ratchet only lets that exact set shrink.

- `duplicate-baseline.json` is machine generated: every existing duplicate relationship (identity = provider path; blob id and marketplace path recorded), its canonical owner, class, justification and remediation id. Never edit it by hand.
- Guard rules (`node scripts/duplicate-guard.mjs`): any duplicate not in the baseline fails (even when the total stays equal or falls); total above the ceiling fails; a baseline entry that is no longer a duplicate fails until `--update-baseline` is run; the baseline must equal its canonical serialization; in a PR it is compared with the base branch (no new entry, ceiling not higher); missing or invalid baseline/backlog/manifest fails closed.
- `--update-baseline` only removes entries (rejects any run that would add one or raise the ceiling). `--init-baseline` works only when no baseline exists.
- Migrations (`*.sql` under prisma migrations, `migration_lock.toml`) are never moved or modified: their blob is pinned and the entries cannot leave the baseline before AH-C2 (`migrationTransitionValidated` in the backlog).
- `remediation-backlog.json` gives owner, responsible agent, dependency and target milestone for the report (CI job summary + `no-copies-ratchet-report` artifact) and the exit criteria.
- Exit: when AH-C2 and the cleanup are done, the ceiling is 0, and this directory and the ratchet code are deleted (plain zero-unauthorised-copies rule again).
- Canonical owners come from the marketplace `apps/api/boundaries/classification.json` decision, recorded in the backlog (the guard calls no other repository).
