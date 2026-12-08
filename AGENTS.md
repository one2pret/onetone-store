# OneTone Store — instructions for AI coding agents

Read [docs/knowledge/README.md](docs/knowledge/README.md), [docs/knowledge/CURRENT_STATUS.md](docs/knowledge/CURRENT_STATUS.md) and the relevant checkpoint before proposing code changes. Read the existing runbooks and the actual source at the target commit. Never treat chat memory as stronger evidence than the repository or approved runtime observations.

## Ground rules

- Check target repository/branch and latest PRs, CI, deployment evidence and service scope before editing.
- Use focused branches/PRs; do not directly push/merge into `main` or `production` without an explicit instruction and independent review.
- Never equate merged source, successful build, deployed runtime, passed local test, staging UAT and approved production launch.
- Separate `GitHub verified`, `operator reported`, `test documented`, `not verified` and `proposed` in reports. Link exact PR, commit, file, run or sanitized evidence.
- Do not enable Xendit LIVE, Biteship LIVE, production checkout, voucher flags or real charges without dedicated approval and transaction UAT. Do not run DB migrations on production without approved backup/restore rehearsal and a separately reviewed release procedure.
- Do not accept client-owned amount, rate, stock, payment state or voucher eligibility as authoritative. Preserve stock, points, affiliate, payment and shipping consistency.
- **Never** reveal, request in chat, copy to Git, or log passwords, SSH private keys, webhook tokens, customer PII, production env files or raw order/payment identifiers.
- Auditor SSH must be least-privilege, key-only, forced-command and host-key pinned. No unrestricted agent shell or direct Docker socket access. A production host audit is read-only and does not approve go-live.
- Update only the affected docs in `docs/knowledge/`, runbooks and UAT evidence; avoid duplicate checkpoints. Raise conflicts between docs and code explicitly.
- Flutter has its own source of truth: `one2pret/onetone-mobile/AGENTS.md` and `docs/ai/`. Align API contracts by inspecting both codebases.

## Current release boundary

PR #102 disables legacy production auto-deploy (merged to `production`). PR #103 adds a host auditor and PR #104 adds a manual SSH GitHub Actions audit (both merged to `main`). They **do not deploy commerce checkout to production**. See [checkpoint](docs/knowledge/checkpoints/2026-12-08-pr102-104-production-readiness.md).

Before modifying production-related functionality, document scope, evidence, feature flags, risk, regression tests, deployment plan, operational owner, monitoring and rollback in the PR.
