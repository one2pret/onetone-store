#!/usr/bin/env bash
# Run only against local test process; never contacts a production host.
set -Eeuo pipefail
cd "$(dirname "$0")/.."

script="scripts/production-readiness-audit.sh"
bash -n "$script"

set +e
output="$(ONETONE_AUDIT_EXPECTED_HOST='this-is-not-the-approved-production-host' bash "$script" 2>&1)"
status=$?
set -e
[[ "$status" -eq 1 ]] || { echo "FAIL: hostname gate must exit 1"; exit 1; }
grep -Fq 'host_identity | FAIL | approved_production_hostname_required' <<< "$output" ||
  { echo "FAIL: wrong-host safety gate not found"; exit 1; }
! grep -Fq 'production_compose | PASS' <<< "$output" ||
  { echo "FAIL: wrong host unexpectedly passed compose gate"; exit 1; }

# Safety regression guards for this deliberately non-mutating phase-1 auditor.
if grep -Eq 'docker_ro[[:space:]]+(exec|run|pull|push|rm|start|stop|restart|create|update|compose)[[:space:]]' "$script"; then
  echo "FAIL: mutating Docker command detected"
  exit 1
fi
if grep -Eq '^[[:space:]]*(curl|wget|mysql|mysqldump|git[[:space:]]+push|docker[[:space:]]+compose[[:space:]]+up)[[:space:]]' "$script"; then
  echo "FAIL: disallowed mutating/network command detected"
  exit 1
fi
grep -Fq 'docker --host unix:///var/run/docker.sock' "$script" ||
  { echo "FAIL: local-only Docker socket guard missing"; exit 1; }
grep -Fq '/etc/onetone/approved-production-host' "$script" ||
  { echo "FAIL: approved host pin missing"; exit 1; }
echo "PASS: syntax, wrong-host fail-closed, local Docker guard, no mutation primitives"
