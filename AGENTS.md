# Agents: kiorly-provider-services (public)

Independent provider service: onboarding, sites and domains, booking coordination, widget and vertical backends. It talks to the marketplace only through signed HTTP service ports and fails closed (`503 MARKETPLACE_HANDLE_UNAVAILABLE`).

## Read first
- [README.md](README.md)
- [docs/](docs)

## Commands (all exist in `package.json`)
- `npm run setup`, `npm run typecheck`, `npm run build`, `npm run test:unit`, `npm run lint:tree`, `npm run derive:schema`.

## Trust boundary
Public repository: no secrets (see `.env.example` for names only), no real data. Own database and configuration; no direct database or import coupling to the marketplace. `npm run demo-data:remove` touches data: never run it against anything but a private test database.

## Rules for every agent
- Never edit a shared main checkout and never clone or copy the repo: use `git worktree add` under `/Users/shall/Documents/Peraonal/Work/_worktrees/kiorly-provider-services/<agent>-<task>` (branch `<agent>/<task>`); run `git worktree list` first and delete your own worktree when finished.
- Normal pushes only: fetch and rebase, never force-push, never rewrite another agent's branch. Check the open PRs and the Clinic agent mailbox (`_docs/agent-mailbox/` in `mshall/kiorly-clinic`) before touching shared paths.
- Never weaken a gate, required check, scan or test; no fake green. No secrets, credentials, real data or PHI in the repo. Kiorly names only (no legacy brand word).
- Write once and reuse: before adding a component, util or helper, search `kiorly-ui-components`, `kiorly-backend-components` and the other Kiorly repos. Shared code is consumed by pinned version or SHA, never copied.
- Platform pin trap: `libs.lock.json` `platform.ref` must be a merged squash SHA on kiorly-backend-components `main` that has `@kiorly/platform/flag-snapshot` (`a2ea0d20` or later; now `3daa3ac6`), NEVER `06ea519c` (a branch commit that is not on main). The signed flag snapshot consumer is the shared one: change it there, not here (`docs/PROVIDER_FLAG_SNAPSHOT_LKG.md`).
- No deploys, no live-infrastructure changes without founder authorization. Use evidence labels only (BUILT, CI VERIFIED, MERGED, MEASURED, CODE-READ, DEPLOYED, UNVERIFIED).

## Founder decision governance (permanent, founder policy 23 Dec 2026; binding for every agent)
- Canonical text: [`_docs/governance/FOUNDER_DECISION_GOVERNANCE.md`](https://github.com/mshall/kiorly-clinic/blob/main/_docs/governance/FOUNDER_DECISION_GOVERNANCE.md) in `mshall/kiorly-clinic`; register: `_docs/architecture-hardening/FOUNDER_PENDING_DECISIONS.md` there.
- Decide routine reversible engineering choices yourself inside approved architecture, quality, security and financial policy; do not escalate them.
- Founder approval is mandatory for: material security policy changes, privileged infrastructure access changes, new financial commitments, production launch authorization, material commercial strategy changes, regulatory or clinical risk acceptance, irreversible infrastructure or data deletion, material weakening of quality or security controls.
- A pending decision blocks only its dependent workstream; independent work continues.
- Register statuses: Approved, Pending Approval, In Progress, Implemented, Verified, Closed, Blocked. Founder approval alone never means implemented; closing needs measurable evidence and independent verification.
- Never expose root credentials, MFA codes or unrestricted admin sessions to agents.
- **Global Agent Operating Policy v1.0 (GAOP, founder P0 policy, 24 Dec 2026):** follow `_docs/governance/GLOBAL_AGENT_OPERATING_POLICY.md` in `mshall/kiorly-clinic` (https://github.com/mshall/kiorly-clinic/blob/main/_docs/governance/GLOBAL_AGENT_OPERATING_POLICY.md). Linked by version, never copied; if unreachable, use its 12 rules in section 2.
