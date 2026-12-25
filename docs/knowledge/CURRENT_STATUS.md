# CURRENT STATUS — OneTone Commerce Production Readiness

**Diperbarui:** 2026-12-24 (checkpoint [`REL-003`](checkpoints/2026-12-24-transaction-integrity.md): PR #109, #110, #111, #114 merged; #112 masih terbuka; `main=9d474bb`, `production=372c671`); sebelumnya 2026-12-19 (audit master Store + Mobile, checkpoint [`REL-002`](checkpoints/2026-12-19-master-audit.md)); sebelumnya 2026-12-09 (audit host production pertama via GitHub Actions). **Source GitHub diverifikasi 2026-12-19:** `main=acba7aeefc18288295c46c04a136df84b35bc915`, `production=372c671f26c8c350fc7a6b742fce8869df9a33b9`. Status runtime bukan dibaca langsung oleh agent.

**Register kerja P0–P4:** [ROADMAP.md](ROADMAP.md). **Inventaris repo, branch, workflow, API:** [MASTER_INVENTORY.md](MASTER_INVENTORY.md).

## Kesimpulan operasional

**NO-GO untuk menyatakan checkout/pembayaran/pengiriman LIVE siap dirilis secara umum.** Gate keselamatan CI/CD dasar sudah maju, tetapi kesiapan database, backup teruji, integritas checkout production, provider LIVE, dan transaksi uji terkontrol belum dibuktikan secara menyeluruh. Jangan menyamakan green audit CI dengan izin penjualan.

| Area | Status | Dasar |
| --- | --- | --- |
| Hentikan legacy auto-deploy production | **SOURCE PASS** | [PR #102](https://github.com/one2pret/onetone-store/pull/102) merged ke `production`. |
| Script host auditor read-only | **SOURCE PASS** | [PR #103](https://github.com/one2pret/onetone-store/pull/103) merged ke `main`; script, static tests dan runbook ada. Belum membuktikan instalasi di VPS. |
| Workflow GitHub Actions auditor manual | **RUNTIME PASS (2026-12-09)** | [PR #104](https://github.com/one2pret/onetone-store/pull/104) merged ke `main`; bootstrap VPS selesai dan [run 48272763778](https://github.com/one2pret/onetone-store/actions/runs/48272763778) berhasil menjalankan host audit melalui SSH forced-command. Hasil audit `UNVERIFIED` (5 check), lihat bagian di bawah. |
| VPS production, app, DB dan resource | **OPERATOR REPORTED, INITIAL PASS** | Audit manual user bertanggal 2026-12-04: app running, MySQL healthy, sumber daya memadai saat itu. Tidak membuktikan health checkout. Data identitas server rinci disimpan di kanal privat, bukan repo ini. |
| Backup/restore production | **UNVERIFIED** | Direktori release-evidence yang diharapkan tidak ditemukan saat audit manual; backup di tempat lain belum disangkal/dibuktikan; restore rehearsal belum tersedia. |
| Riwayat migrasi dan parity DB production | **UNVERIFIED** | Butuh readonly DB identity dan pemeriksaan jurnal/checkpoint/schema sebelum keputusan migrasi. |
| Xendit TEST, replay PAID | **OPERATOR-REPORTED PASS TERBATAS** | Pengguna sebelumnya melaporkan transaksi sandbox dan replay PAID tunggal, tanpa pergerakan stok tambahan. Cocokkan ulang dengan bukti DB/provider TEST sebelum sign-off matriks resmi. |
| Atomic voucher EXPIRED / replay | **UAT NOT VERIFIED** | Provider-backed EXPIRED dan replay lengkap belum dibuktikan selesai untuk rangkaian kandidat. |
| Xendit dan Biteship LIVE | **UNVERIFIED** | Aktivasi kredensial, webhook delivery, booking kurir, refund/expiry, dan order fulfillment nyata memerlukan UAT/approval tersendiri. |
| Checkout production web + API | **HARDENING REQUIRED (runtime)** | Runtime production masih memakai jalur lama dengan transaksi terpisah, pricing/stock dan invoice failure risks; lihat [audit checkout](../checkout-production-preflight-v01.md). Perbaikannya sudah di `main` (baris di bawah) tetapi belum dirilis. |
| Mobile production transactions | **NOT APPROVED** | Read-only beta bukan bukti checkout Android LIVE; cek status saat ini langsung pada repo private `one2pret/onetone-mobile`. |
| Ongkir server-trusted di checkout legacy (web + `POST /api/orders`) | **FIXED DI `main`, BELUM DEPLOY** | Ditemukan 2026-12-19 (`SEC-CHK-001`). [PR #107](https://github.com/one2pret/onetone-store/pull/107) merged ke `main` 2026-12-21 (`0137ae6`). Source `production` dan runtime yang berjalan masih memakai nilai ongkir dari client sampai rilis terkendali. |
| Integritas pembayaran, checkout, dan webhook legacy | **MERGED_NOT_DEPLOYED** | `CHK-ATOM-001` ([#109](https://github.com/one2pret/onetone-store/pull/109)), `SEC-AUTHZ-001` dan `SEC-WH-002` ([#110](https://github.com/one2pret/onetone-store/pull/110)), `PAY-WH-001` ([#111](https://github.com/one2pret/onetone-store/pull/111)), `VCH-QUOTA-001`, `PTS-CAP-001` dan `AFF-PAY-001` ([#114](https://github.com/one2pret/onetone-store/pull/114)). Runtime tidak berubah sampai rilis terkendali. |
| Proteksi branch `main`/`production` | **NOT CONFIGURED (API)** | `GOV-BP-001`; perlu setting owner. |

## Status branch dan deployment

- `main` dan `production` **diverged**, bukan sekadar tertinggal satu PR. Perbandingan 2026-12-25 menunjukkan `main` 263 commit ahead dan 3 behind relatif `production` (248/3 pada 2026-12-19, 240/3 pada checkpoint 2026-12-08). **Jangan mass-merge main → production** tanpa audit delta dan rencana migrasi/rollback.
- PR #102 masuk ke branch `production`; PR #103–104 masuk ke `main`. Tidak ada bukti bahwa tiga PR ini mengganti image aplikasi yang sedang berjalan atau mengaktifkan pembayaran LIVE.
- Dokumentasi historis `docs/checkout/go-live-readiness-review.md` bertanggal November; beberapa klaimnya tentang auto-deploy production sudah superseded oleh PR #102. Gunakan checkpoint ini dan HEAD aktual untuk status terbaru.

## Pekerjaan berikutnya (urut dan dengan approval)

1. ~~**Selesaikan bootstrap auditor**~~ — **SELESAI 2026-12-09** (lihat bagian *Audit host production pertama* di bawah).
2. ~~**Jalankan GitHub Actions audit**~~ — **SELESAI 2026-12-09**, hasil `UNVERIFIED` (exit 3) sesuai harapan.
3. **Backup + restore rehearsal** (dimajukan sebelum DB preflight, lihat [`D-REL-005`](DECISIONS.md)) dengan checksum, restore ke container sekali-pakai tanpa network, dan pencocokan jumlah baris per tabel; pisahkan otorisasi backup dari deployment.
4. **Production DB Preflight v0.2**: pemeriksaan SELECT-only atas riwayat migrasi, checkpoint dan skema dengan identitas DB khusus read-only; snapshot sumber dan clone disposable. Tidak menjalankan migrator terhadap DB production.
5. **Checkout hardening** web dan API (register `SEC-CHK-001`, `CHK-ATOM-001`, `PAY-WH-001`; kode sudah merged ke `main` per 2026-12-24, belum deploy): trusted quote, inventori/stock & voucher/points transactional consistency, order/invoice recovery, Xendit PAID/EXPIRED idempotency, Biteship booking/tracking. UAT TEST pada staging.
6. **Controlled release** manual dengan immutable image digest, environment approval, smoke checks, lalu hanya setelah owner mengizinkan: satu order/pembayaran dan pengiriman LIVE yang terkontrol.
7. **Soft launch website dahulu**, mobile rollout setelah API/checkout auth dan perangkat Android lulus UAT; terbitkan laporan owner berbasis evidence.

Gate kecil yang bisa disisipkan kapan saja: audit `external_auto_deploy` (cron/watchtower/hook eksternal) dan `healthcheck` untuk container app di `docker-compose.prod.yml`.
## Audit host production pertama — 2026-12-09

**GITHUB VERIFIED.** Bootstrap operator selesai: script auditor root-owned (checksum cocok dengan `scripts/production-readiness-audit.sh` di `main`), user `auditbot` tanpa password dan tanpa grup docker/sudo, `authorized_keys` `restrict,command=...`, sudoers satu perintah, sshd `Match User auditbot` tanpa forwarding/TTY. Fingerprint host key ED25519 dicocokkan secara independen antara output VPS dan keyscan sebelum disimpan sebagai secret. Uji negatif dari workstation operator: perintah arbitrer tetap hanya menjalankan auditor; stdio forwarding ke port DB ditolak (`administratively prohibited`).

Environment `production-audit`: required reviewer pemilik repo (self-review diizinkan karena developer tunggal), deployment branch hanya `main`, admin bypass dimatikan.

[Run 48272763778](https://github.com/one2pret/onetone-store/actions/runs/48272763778) (manual, di-approve pemilik): job `success`, auditor `RESULT | UNVERIFIED` (exit 3).

| Check | Hasil |
| --- | --- |
| `host_identity`, `local_docker_guard`, `production_compose`, `onetone-app`, `onetone-db`, `compose_network`, `disk_usage` (39%) | PASS |
| `app_healthcheck` | UNVERIFIED — container app belum punya healthcheck |
| `backup_restore` | UNVERIFIED — bukti backup dan restore belum ada |
| `db_schema_migrations` | UNVERIFIED — perlu DB preflight SELECT-only terpisah |
| `xendit_biteship_live` | UNVERIFIED — perlu verifikasi dashboard provider |
| `external_auto_deploy` | UNVERIFIED — cron/watchtower/hook eksternal belum diaudit |

Job hijau berarti audit **berhasil dieksekusi**, bukan izin go-live. Status LIVE tetap **NO-GO**.

## Cara agent melanjutkan

Baca [checkpoint PR #102–104](checkpoints/2026-12-08-pr102-104-production-readiness.md), [keputusan](DECISIONS.md), [runbook GitHub audit](../runbooks/production-audit-github-actions-v01.md), lalu periksa HEAD/CI/run terbaru. Jangan mengasumsikan akun, Environment secrets, SSH, backup dan uji provider sudah dipasang. Beri pembuktian terpisah untuk `code merged`, `runtime running`, `tested` dan `business approved`.

**Pemilik operasi:** operator VPS dan pemilik repo (manusia) untuk SSH/bootstrap, GitHub Environment dan persetujuan produksi; agent hanya mengusulkan/mengaudit perubahan dan melaporkan evidence.
