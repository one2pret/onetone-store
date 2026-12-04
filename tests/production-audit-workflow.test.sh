#!/usr/bin/env bash
# Static control-plane guard. Does not connect to a remote host.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
f=".github/workflows/production-readiness-audit.yml"

grep -Fxq "  workflow_dispatch:" "$f"
! grep -Eq '^  (push|pull_request|schedule|repository_dispatch|workflow_run):' "$f"
grep -Fq "github.event_name == 'workflow_dispatch'" "$f"
grep -Fq "github.ref == 'refs/heads/main'" "$f"
grep -Fq "github.repository == 'one2pret/onetone-store'" "$f"
grep -Fxq "    environment: production-audit" "$f"
grep -Fxq "  contents: read" "$f"
grep -Fq 'AUDIT_SETUP_APPROVED: ${{ vars.ONETONE_AUDIT_SETUP_APPROVED }}' "$f"
grep -Fq 'AUDIT_SSH_KEY: ${{ secrets.ONETONE_AUDIT_SSH_KEY }}' "$f"
grep -Fq 'AUDIT_KNOWN_HOSTS: ${{ secrets.ONETONE_AUDIT_KNOWN_HOSTS }}' "$f"
grep -Fq "StrictHostKeyChecking=yes" "$f"
grep -Fq "BatchMode=yes" "$f"
grep -Fq "ClearAllForwardings=yes" "$f"
grep -Fq "ssh -F /dev/null -T" "$f"
grep -Fq "ONETONE_PRODUCTION_AUDIT | v0.1 | READ_ONLY" "$f"
! grep -Eq '(^[[:space:]]*(docker|mysql|mysqldump|curl|wget)[[:space:]]|ssh[[:space:]]+-t|[[:space:]]+(docker[[:space:]]+compose|npm[[:space:]]+run))' "$f"
echo "PASS: production audit workflow requires manual main-only dispatch, environment approval gate, pinned read-only SSH and narrow log output"
