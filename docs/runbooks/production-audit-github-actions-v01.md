# OneTone Production Auditor v0.1 — Run via GitHub Actions

**Status:** manual collection only, not a production release or approval to receive LIVE payments.

## Confirmed initial context (operator observation, not checked by this PR)

- VPS production runs `onetone-app-prod` and healthy `onetone-db-prod` (MySQL 8.0).
- Host disk use was 39%, and available memory approximately 2 GiB at the time of the manual check.
- `/opt/apps/onetone-store/release-evidence` was not present. That does not prove that no backup exists.
- The server also hosts Odoo 19 and Beszel. This auditor must not restart or disturb any service.

## Security design

1. The workflow lives on `main` and only runs from a human **Run workflow** action. No push/PR/schedule trigger. No checkout, third-party Actions, Docker commands or DB credentials in the GitHub-hosted job.
2. Job uses GitHub Environment `production-audit`, with required reviewers, self-review prevention and branch restriction to `main` wherever the plan supports these protection rules. It also fails closed until `ONETONE_AUDIT_SETUP_APPROVED=true`.
3. A separate **audit-only** ED25519 key connects to a dedicated `auditbot` Linux user, which is *not* in the Docker group and cannot log in by password.
4. The audit key is restricted in `authorized_keys` to exactly one root-owned script, using `restrict,command=...`. The script has only metadata read operations, pinned production hostname and local Docker socket guard.
5. The GitHub runner pins the SSH server host key via independently verified known_hosts. SSH uses BatchMode and rejects passwords, agent forwarding, remote forwarding and unknown host keys.
6. Output goes to Actions logs and Job Summary after a strict allowlist of check names/short printable details. This first-phase check cannot read secrets, run SQL, confirm Xendit or Biteship LIVE, or prove a backup is restorable.

## A. Review and merge safely

Review the PR, check all CI, and merge only to `main`. This step changes **no** VPS files, production branch, production image, checkout or database. Do not use `workflow_dispatch` until B and C are completed.

## B. One-time VPS bootstrap by authorized operator

While connected to the approved **production VPS**, first confirm the hostname and the installed script against the reviewed merged Git commit. Obtain the auditor script via a trusted local Git checkout and secure copy (not by executing remote web content).

Install the approved script owned by root. The following is illustrative; the path to the verified transferred script must be adjusted.

~~~bash
hostname -s
sudo install -o root -g root -m 0755 /path/to/reviewed/production-readiness-audit.sh \
  /usr/local/sbin/onetone-production-readiness-audit.sh
sudo install -d -o root -g root -m 0755 /etc/onetone
# The file must contain the verified output of hostname -s from the true production VPS.
hostname -s | sudo tee /etc/onetone/approved-production-host >/dev/null
sudo chown root:root /etc/onetone/approved-production-host
sudo chmod 0444 /etc/onetone/approved-production-host
sudo /usr/local/sbin/onetone-production-readiness-audit.sh
~~~

Do not run this on staging. A result of exit code `3` (`UNVERIFIED`) is expected until the separate backup, DB and provider checks are completed.

Create a **dedicated** key on your secure Mac or operator workstation. Do not paste the private key into ChatGPT or a public repository.

~~~bash
ssh-keygen -t ed25519 -f ~/.ssh/onetone-prod-ghaudit -C onetone-prod-ghaudit -N ''
~~~

Operator must install only the generated **public key** as the `auditbot` authorized key and restrict it to the exact command:

~~~text
restrict,command="/usr/bin/sudo -n /usr/local/sbin/onetone-production-readiness-audit.sh" ssh-ed25519 <PUBLIC-KEY> onetone-prod-ghaudit
~~~

Create account `auditbot` without password login and with no Docker-group membership. Protect `~auditbot/.ssh` and `authorized_keys` permissions; use `visudo` to allow one exact command:

~~~text
auditbot ALL=(root) NOPASSWD: /usr/local/sbin/onetone-production-readiness-audit.sh
~~~

Do not give `auditbot` a generic sudo shell, `docker` permissions, Docker socket access, or any production provider credential. Operators should also enforce password login disabled and forwarding/TTY disabled for `auditbot` in SSHD config, validate SSHD config before reload, and check the forced command behavior. Use an audit-specific firewall allowlist if practical; hosted runners may use changing IPs.

From a trusted initial SSH connection to production, independently verify the server ED25519 host-key fingerprint, e.g. `sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Retrieve the matching hostname/IP-specific known_hosts line to put in the GitHub secret, then verify its fingerprint against the independently observed value. Never trust a fresh `ssh-keyscan` result alone.

Test the restricted key locally first, with pinned host key and no remote command. The test must return only the auditor result, not an interactive shell, and must never prompt for a password. Expected exit 3 is not a failure to execute the auditor.

## C. GitHub Environment configuration (manual)

Repository Settings → Environments → create `production-audit`. Apply: required independent reviewers and prevent self-review (where available), deployment branch policy restricted to `main`, and prohibit admin bypass if supported. Do not reuse deployment environment `production` or deployment secrets.

| Environment variable | Value |
| --- | --- |
| `ONETONE_AUDIT_HOST` | Trusted public SSH host/IP for the verified production VPS (do not guess from its OS hostname) |
| `ONETONE_AUDIT_SSH_PORT` | Approved SSH port, typically `22` |
| `ONETONE_AUDIT_SETUP_APPROVED` | `true` only after the forced command, host key and reviewers have been checked |

| Environment secret | Required content |
| --- | --- |
| `ONETONE_AUDIT_SSH_KEY` | Dedicated audit-only ED25519 **private** key stored in GitHub Environment Secrets |
| `ONETONE_AUDIT_KNOWN_HOSTS` | Hostname/IP-specific SSH ED25519 known_hosts line, fingerprint verified independently |

Nothing above should be pasted into the chat other than the non-secret audit result. Do not use or duplicate `VPS_SSH_KEY_PROD`, root credentials, MySQL credentials or Xendit/Biteship keys.

## D. Run from GitHub and review in ChatGPT

1. Open the repository **Actions** page and select **OneTone Production Readiness Audit (read-only)**.
2. Choose **Run workflow** on branch `main`; complete GitHub Environment approval if prompted.
3. Open the run and check its Job Summary. An `UNVERIFIED` classification is expected while DB, backup and provider checks remain pending. A green Actions job means **the audit command executed**, not that OneTone is ready for live transactions.
4. Share the GitHub Actions **run URL** in ChatGPT. With the connected GitHub integration, ChatGPT can inspect the job result and help plan the next bounded audit. No private key, password or database dump is needed in chat.

## E. Stop criteria / next steps

- Missing/changed host key, wrong hostname, missing forced-command signature, SSH failure, database container unhealthy or disk over 90% → stop and review.
- GitHub Actions workflow must never run `docker compose`, migrations, provider API calls, or SQL writes.
- Next phase: separate SELECT-only DB journal/schema preflight with a **dedicated readonly DB identity**, backup/restore rehearsal on an isolated clone, and production provider verification. Never infer GO-LIVE from this host-only snapshot.
