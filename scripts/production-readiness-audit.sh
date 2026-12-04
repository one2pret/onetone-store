#!/usr/bin/env bash
# OneTone production readiness snapshot v0.1.
# READ ONLY: no database login, provider calls, network requests or Docker mutations.
set -Eeuo pipefail
export LC_ALL=C
umask 077

failures=0
unverified=0
record() {
  local check="$1" status="$2" detail="$3"
  printf '%s | %s | %s\n' "$check" "$status" "$detail"
  case "$status" in
    FAIL) failures=$((failures + 1)) ;;
    UNVERIFIED) unverified=$((unverified + 1)) ;;
  esac
}
finish() {
  if (( failures > 0 )); then
    printf 'RESULT | FAIL | %d failed, %d unverified\n' "$failures" "$unverified"
    exit 1
  fi
  if (( unverified > 0 )); then
    printf 'RESULT | UNVERIFIED | %d checks need operator evidence\n' "$unverified"
    exit 3
  fi
  printf 'RESULT | PASS | all checks passed\n'
}
printf 'ONETONE_PRODUCTION_AUDIT | v0.1 | READ_ONLY\n'

# The approved hostname must be provisioned separately, not inferred from
# GitHub, chat, a remote Docker context or an arbitrary private IP.
expected=""
if [[ -r /etc/onetone/approved-production-host ]]; then
  IFS= read -r expected < /etc/onetone/approved-production-host || true
else
  expected="${ONETONE_AUDIT_EXPECTED_HOST:-}"
fi
actual="$(hostname -s 2>/dev/null || true)"
if [[ ! "$expected" =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,100}$ ||
      "$actual" != "$expected" || "${actual,,}" == "vm-7-242-ubuntu" ]]; then
  record "host_identity" "FAIL" "approved_production_hostname_required"
  finish
fi
record "host_identity" "PASS" "approved_hostname_matches"

# Do not permit an operator/agent session to redirect Docker to any remote host.
if [[ -n "${DOCKER_HOST:-}" || -n "${DOCKER_CONTEXT:-}" ]]; then
  record "local_docker_guard" "FAIL" "remote_docker_context_not_permitted"
  finish
fi
record "local_docker_guard" "PASS" "unix_socket_only"

prod_dir="/opt/apps/onetone-store"
if [[ ! -r "$prod_dir/docker-compose.prod.yml" ||
      "$(cd "$prod_dir" 2>/dev/null && pwd -P || true)" != "$prod_dir" ]]; then
  record "production_compose" "FAIL" "approved_compose_path_required"
  finish
fi
record "production_compose" "PASS" "compose_file_present"

if ! command -v docker >/dev/null 2>&1; then
  record "docker_cli" "FAIL" "docker_unavailable"
  finish
fi
docker_ro() {
  docker --host unix:///var/run/docker.sock "$@" 2>/dev/null
}

# Metadata only. Do not fetch raw environment, mounts, network IPs or logs.
inspect_one() {
  local name="$1" service="$2" recordline running health label file image image_ref
  if ! recordline="$(docker_ro inspect --type container --format \
    '{{.State.Running}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}|{{.Image}}|{{.Config.Image}}' "$name")"; then
    record "$service" "FAIL" "container_missing_or_unreadable"
    return
  fi
  IFS='|' read -r running health label file image image_ref <<< "$recordline"
  if [[ "$running" != "true" ||
        "$label" != "$service" ||
        "$file" != "$prod_dir/docker-compose.prod.yml" ||
        ! "$image" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    record "$service" "FAIL" "runtime_or_compose_identity_mismatch"
    return
  fi
  if [[ "$service" == "onetone-db" && "$health" != "healthy" ]]; then
    record "$service" "FAIL" "database_container_not_healthy"
    return
  fi
  record "$service" "PASS" "running; image_sha256_prefix=${image:7:12}"
  if [[ "$service" == "onetone-app" && "$health" == "none" ]]; then
    record "app_healthcheck" "UNVERIFIED" "no_container_healthcheck"
  fi
}
inspect_one "onetone-app-prod" "onetone-app"
inspect_one "onetone-db-prod" "onetone-db"

# Docker network identity is checked without printing IP or private network data.
app_networks="$(docker_ro inspect --type container --format \
  '{{range .NetworkSettings.Networks}}{{println .NetworkID}}{{end}}' onetone-app-prod || true)"
db_networks="$(docker_ro inspect --type container --format \
  '{{range .NetworkSettings.Networks}}{{println .NetworkID}}{{end}}' onetone-db-prod || true)"
shared=0
while IFS= read -r net; do
  if [[ "$net" =~ ^[a-f0-9]{64}$ ]] && grep -Fxq -- "$net" <<< "$db_networks"; then
    shared=1
    break
  fi
done <<< "$app_networks"
if (( shared == 1 )); then
  record "compose_network" "PASS" "shared_docker_network"
else
  record "compose_network" "FAIL" "shared_network_not_verified"
fi

disk_used="$(df -Pk "$prod_dir" 2>/dev/null | awk 'NR==2 {gsub(/%/,"",$5); print $5}' || true)"
if [[ "$disk_used" =~ ^[0-9]+$ ]]; then
  if (( disk_used >= 90 )); then
    record "disk_usage" "FAIL" "percent_used=$disk_used"
  elif (( disk_used >= 80 )); then
    record "disk_usage" "UNVERIFIED" "percent_used=$disk_used; capacity_review_needed"
  else
    record "disk_usage" "PASS" "percent_used=$disk_used"
  fi
else
  record "disk_usage" "UNVERIFIED" "disk_capacity_not_readable"
fi

# Optional operator-owned backup path: only file presence is inspected.
# A file on disk does NOT establish valid backup, checksum or restore readiness.
backup="${ONETONE_AUDIT_APPROVED_BACKUP:-}"
if [[ -n "$backup" && -f "$backup" && -s "$backup" ]]; then
  record "backup_restore" "UNVERIFIED" "backup_file_present; restore_rehearsal_not_proven"
else
  record "backup_restore" "UNVERIFIED" "backup_and_restore_evidence_required"
fi
record "db_schema_migrations" "UNVERIFIED" "requires_separate_select_only_database_preflight"
record "xendit_biteship_live" "UNVERIFIED" "provider_dashboard_approval_required"
record "external_auto_deploy" "UNVERIFIED" "cron_watchtower_external_hooks_not_audited"
finish
