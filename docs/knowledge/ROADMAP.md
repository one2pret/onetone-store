# ONETONE — Master Development Register dan Roadmap P0–P4

- **ID:** `ROAD-001`
- **Disusun:** 2026-12-19 dari audit `INV-001` dan checkpoint `REL-001`/`REL-002`.
- **Diperbarui:** 2026-12-26 dari GitHub API, riwayat git, dan latihan backup staging: `main=b6fe53f`, `production=372c671`, `main` 276 commit ahead / 3 behind `production`. Checkpoint terakhir: [`REL-003`](checkpoints/2026-12-24-transaction-integrity.md).
- **Aturan:** perbarui baris yang ada (ID stabil), jangan buat register baru. Baris diurutkan menurut prioritas. Kolom **Status** hanya berisi satu kata dari kosakata: `PROPOSED`, `IN_PROGRESS`, `IMPLEMENTED_LOCAL`, `TESTED`, `UAT_PASS`, `STAGING_VERIFIED`, `MERGED_NOT_DEPLOYED`, `PRODUCTION_INSTALLED`, `PRODUCTION_VERIFIED`, `HOLD`, `BLOCKED`. Draft PR terbuka ditulis `IN_PROGRESS` atau `TESTED` sesuai bukti test. PR, commit, tanggal, dan keterangan masuk kolom **Bukti**. Setiap perubahan status dicatat di bagian [Riwayat perubahan status](#riwayat-perubahan-status).
- **Merged bukan deployed:** `MERGED_NOT_DEPLOYED` berarti kode ada di `main` dan belum berjalan di staging maupun production. Merge ke `main` hanya memicu build image; deploy staging butuh dispatch manual, dan production mengikuti `REL-PROMO-001`.
- **Otoritas:** GREEN = agent boleh mandiri (branch, test, draft PR). YELLOW = perlu konfirmasi owner. RED = perlu persetujuan eksplisit owner.

## Prioritas

- **P0** — keamanan transaksi, integritas data, atau blocker go-live. Dikerjakan sebelum fitur baru.
- **P1** — gate rilis dan keandalan operasional.
- **P2** — kelengkapan produk menuju soft launch.
- **P3** — perbaikan proses dan maintainability.
- **P4** — fitur bisnis yang ditunda.

## Register

| ID | P | Repo | Item | Status | Bukti | Otoritas | Dependensi / blocker | Next action |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `SEC-CHK-001` | P0 | store | Ongkir di checkout legacy (Server Action web dan `POST /api/orders`) dibaca dari client, bukan dari quote server. Source `production` masih memakai nilai dari client. | MERGED_NOT_DEPLOYED | [PR #107](https://github.com/one2pret/onetone-store/pull/107) merged ke `main` 2026-12-21, merge `0137ae6`. | deploy RED | `REL-PROMO-001` | UAT staging jalur web dan `POST /api/orders`: tarif benar sukses, harga diubah 409, alamat tanpa koordinat 422. |
| `CHK-ATOM-001` | P0 | store | Checkout legacy belum satu transaksi; kegagalan invoice tetap dilaporkan sukses. | MERGED_NOT_DEPLOYED | [PR #109](https://github.com/one2pret/onetone-store/pull/109) (commit `7e93e96`, `5df4a2d`) masuk `main` 2026-12-24 lewat merge PR #114 `9d474bb`; GitHub menandai #109 merged. | deploy RED | `REL-PROMO-001` | UAT staging checkout web dan API: sukses, Xendit gagal (order batal, keranjang kembali), double submit. |
| `PAY-WH-001` | P0 | store | Siklus pembayaran Xendit legacy (webhook, sinkronisasi halaman, cron, batal, bayar ulang) belum atomic dan belum punya penjagaan transisi terminal serta cek nominal. | MERGED_NOT_DEPLOYED | [PR #111](https://github.com/one2pret/onetone-store/pull/111) (commit `7d1d8fa`) masuk `main` 2026-12-24 lewat merge PR #114 `9d474bb`; GitHub menandai #111 merged. | deploy RED; konfigurasi webhook YELLOW | `REL-PROMO-001` | UAT staging Xendit TEST untuk PAID, EXPIRED, replay, batal, dan bayar ulang. |
| `SEC-AUTHZ-001` | P0 | store | Pemeriksaan peran pada Server Action admin dan aktor audit log diperketat; cron dan token API menolak bila secret tidak terpasang. | MERGED_NOT_DEPLOYED | [PR #110](https://github.com/one2pret/onetone-store/pull/110) merged ke `main` 2026-12-24, merge `325107f`. | deploy RED | `REL-PROMO-001` | UAT staging: aksi admin per peran, cron dan token API tanpa secret ditolak. |
| `SEC-WH-002` | P0 | store | Webhook kurir hanya menjadi pemicu; status dibaca ulang dari Biteship dan diterapkan dalam satu transaksi. | MERGED_NOT_DEPLOYED | [PR #110](https://github.com/one2pret/onetone-store/pull/110) merged ke `main` 2026-12-24, merge `325107f`. | deploy RED | `REL-PROMO-001` | UAT staging dengan Biteship sandbox. |
| `OPS-PROD-001` | P0 | store/VPS | Pastikan apakah checkout website production saat ini dapat diakses publik dan memakai Xendit LIVE. Jika ya, `SEC-CHK-001` berlaku pada transaksi nyata. | PROPOSED | — | YELLOW (cek operator), RED (mematikan checkout) | Akses dashboard Xendit dan VPS oleh owner | Owner memeriksa key mode Xendit production dan apakah halaman checkout aktif. |
| `SEC-AUTH-001` | P0 | store/VPS | `CLAUDE.md` di repo public menyebut akun demo dengan password default dari seed. Pastikan seed tidak pernah dijalankan di production, atau akun itu tidak ada/diganti. | PROPOSED | — | YELLOW (cek DB read-only oleh operator) | — | Operator memeriksa keberadaan akun demo di DB production; agent merapikan `CLAUDE.md` di PR terpisah. |
| `OPS-BKP-001` | P0 | VPS | Backup + restore rehearsal production (`D-REL-005`). | IN_PROGRESS | Latihan staging LULUS 2026-12-26 dengan [panduan](../runbooks/backup-restore-rehearsal-v01.md) ([PR #115](https://github.com/one2pret/onetone-store/pull/115)): 46 tabel identik di clone tanpa network, migrator `b6fe53f` PASS `applied: 0`, bukti rehearsal staging untuk `b6fe53f` tersimpan di host ([riwayat latihan](../runbooks/backup-restore-rehearsal-v01.md#riwayat-latihan)). Production belum. | RED | Akses VPS production operator; persetujuan tertulis owner untuk backup production | Operator menjalankan langkah 1–6 dan 9 panduan yang sama di production (`onetone-db-prod`, `/opt/apps/onetone-store`). |
| `OPS-DBP-001` | P0 | store/VPS | Production DB Preflight v0.2 SELECT-only. | BLOCKED | — | RED | `OPS-BKP-001` | Setelah backup terbukti, buat user read-only dan jalankan preflight. |
| `API-MOB-001` | P1 | store | Kontrak API mobile: varian, urutan katalog tetap, aturan keranjang bersama, hapus akun lengkap. | TESTED | Draft [PR #112](https://github.com/one2pret/onetone-store/pull/112) terbuka; CI hijau pada `d5352e5`. | GREEN untuk PR; merge YELLOW; deploy RED | — | Owner review dan merge; mobile memakai field baru. |
| `VCH-QUOTA-001` | P1 | store | Voucher bersama: batas per pengguna belum ditegakkan dan kuota baru dihitung saat lunas. | MERGED_NOT_DEPLOYED | [PR #114](https://github.com/one2pret/onetone-store/pull/114) (commit `11023ee`) merged ke `main` 2026-12-24, merge `9d474bb`. | deploy RED | `REL-PROMO-001` | Owner memeriksa nilai "Maksimal per user" voucher aktif sebelum rilis. |
| `PTS-CAP-001` | P1 | store | Penukaran poin melebihi nilai belanja tetap memotong semua poin; nilai pecahan dan total 0 belum ditangani. | MERGED_NOT_DEPLOYED | [PR #114](https://github.com/one2pret/onetone-store/pull/114) merged ke `main` 2026-12-24, merge `9d474bb`. | deploy RED | `REL-PROMO-001` | UAT staging bersama checkout. |
| `AFF-PAY-001` | P1 | store | Permintaan payout afiliasi belum menghitung saldo di dalam transaksi yang sama. | MERGED_NOT_DEPLOYED | [PR #114](https://github.com/one2pret/onetone-store/pull/114) merged ke `main` 2026-12-24, merge `9d474bb`. | deploy RED | `REL-PROMO-001` | UAT staging payout: diajukan, disetujui, selesai, ditolak. |
| `BIZ-REFUND-001` | P1 | store | Kebijakan pembatalan pesanan yang sudah dibayar: refund, poin, voucher. Saat ini manual. | PROPOSED | — | owner | Keputusan bisnis | Owner menetapkan aturan; agent mengimplementasikan. |
| `GOV-BP-001` | P1 | store | `main` dan `production` tidak terproteksi menurut API branch. | PROPOSED | API branch `main` melaporkan `protected=false` per 2026-12-25. | YELLOW (setting repo oleh owner) | — | Owner mengaktifkan ruleset: wajib PR + CI hijau, blok force-push/delete. |
| `OPS-HC-001` | P1 | store | Container app production tanpa healthcheck; `external_auto_deploy` belum diaudit. | PROPOSED | — | GREEN untuk PR compose; deploy RED | — | PR kecil healthcheck `docker-compose.prod.yml`; operator audit cron/watchtower. |
| `VCH-RC-001` | P1 | store | Atomic Voucher RC v0.9: seluruh matriks UAT staging `UNVERIFIED`. | BLOCKED | [Panduan UAT staging](../uat/staging-transaction-integrity-v01.md) untuk alur `ORD` tersedia ([PR #115](https://github.com/one2pret/onetone-store/pull/115)); UAT belum dijalankan. | RED (staging data) | Backup/restore rehearsal staging | Operator menyediakan backup staging; jalankan clone rehearsal lalu matriks UAT. |
| `REL-PROMO-001` | P1 | store | Promosi `main` → `production` belum direncanakan per delta. | PROPOSED | `main` 263 ahead / 3 behind `production` per 2026-12-25 (248/3 pada 2026-12-19). | RED | `OPS-BKP-001`, `OPS-DBP-001`, UAT staging item `MERGED_NOT_DEPLOYED` | Susun daftar delta per area dan rencana rilis digest via `release-production.yml`. |
| `SHP-LIVE-001` | P1 | store | Biteship LIVE: booking/AWB/tracking produksi belum diuji (hanya sandbox). | PROPOSED | — | RED (kredensial LIVE) | `CHK-ATOM-001`, `SEC-WH-002` | Rancang alur booking production dengan gate, UAT sandbox dulu. |
| `CI-LOCK-001` | P1 | store | `package-lock.json` tidak sinkron, ada `pnpm-lock.yaml` dan `pnpm-workspace copy.yaml`. | PROPOSED | — | GREEN | — | PR terpisah: pilih satu package manager, perbaiki lockfile, CI pakai install yang reproducible. |
| `LEGAL-001` | P2 | store | Halaman kebijakan privasi dan penghapusan akun untuk syarat Google Play. | BLOCKED | — | owner | Identitas usaha dan kontak resmi | Owner memberi data; agent menyusun draf halaman. |
| `MOB-UAT-001` | P2 | mobile | Production beta APK: login/cart belum lulus UAT perangkat. | HOLD | — | GREEN untuk dokumentasi | Owner + perangkat | Jalankan UAT `PRODUCTION_BETA_V01_UAT.md`. |
| `MOB-CHK-001` | P2 | mobile | Checkout production di Android. | BLOCKED | Dependensi backend sudah merged di `main` tetapi belum deploy. | RED | `SEC-CHK-001`, `CHK-ATOM-001`, `PAY-WH-001`, `API-MOB-001` | Tunggu backend lulus UAT staging dan rilis. |
| `MOB-PLAY-001` | P2 | mobile | Keputusan akun Play Console (perusahaan/pribadi). | HOLD | — | owner | Keputusan bisnis | Owner memutuskan. |
| `MOB-PR-001` | P3 | mobile | PR lama #2, #5, #10, #26 kemungkinan sudah digantikan PR lain. | PROPOSED | Audit 2026-12-19; belum dicek ulang. | YELLOW (menutup PR) | — | Owner konfirmasi lalu tutup. |
| `REPO-BR-001` | P3 | store | Branch lama yang sudah tercakup di `main`. | PROPOSED | 56 dari 59 branch tercakup per audit 2026-12-19; total branch 68 per 2026-12-25, belum dihitung ulang. | YELLOW (hapus branch) | — | Hitung ulang, owner konfirmasi, lalu hapus. |
| `DOC-001` | P3 | store | `CLAUDE.md` sprint usang (Juli 2026), README produk perlu sinkron dengan knowledge. | PROPOSED | — | GREEN | `SEC-AUTH-001` | PR dokumentasi. |
| `KNOW-001` | P3 | knowledge | Repo private `onetone-knowledge` untuk keputusan bisnis dan bukti privat. | PROPOSED | — | YELLOW (membuat repo) | — | Owner memutuskan apakah dibuat. |
| `MON-001` | P3 | VPS | Monitoring transaksi (error checkout, webhook gagal, invoice pending). | PROPOSED | — | YELLOW | Soft launch | Rancang alert minimal. |
| `BIZ-PPOB-001` | P4 | store | PPOB dan seller onboarding. | HOLD | Ditunda sesuai `CLAUDE.md` Phase 5+. | owner | MVP selesai | — |

## Urutan eksekusi yang diusulkan

1. **Sekarang (owner):** review PR terbuka: #112 (`API-MOB-001`). Berikutnya (GREEN, agent): `OPS-HC-001`, `CI-LOCK-001`.
2. **Paralel (owner/operator):** `OPS-PROD-001`, `SEC-AUTH-001`, `GOV-BP-001`, lalu `OPS-BKP-001` → `OPS-DBP-001`.
3. **UAT staging (perlu persetujuan owner):** semua item `MERGED_NOT_DEPLOYED` diuji dengan Xendit TEST dan Biteship sandbox, lalu `VCH-RC-001`.
4. **Rilis terkendali:** `REL-PROMO-001` dengan digest, backup hash, rehearsal hash dan approval owner. Satu transaksi LIVE terkontrol.
5. **Mobile:** `MOB-UAT-001` → `MOB-CHK-001` setelah backend lulus.

Tidak ada item di register ini yang berarti izin deploy atau perubahan production.

## Riwayat perubahan status

Hanya perubahan status sejak register disusun. Bukti diverifikasi dari GitHub API dan riwayat git `main`.

| Tanggal | ID | Dari → ke | Bukti |
| --- | --- | --- | --- |
| 2026-12-21 | `SEC-CHK-001` | PROPOSED → MERGED_NOT_DEPLOYED | PR #107 merged, `0137ae6`. |
| 2026-12-21 | `CHK-ATOM-001` | PROPOSED → `IN_REVIEW` | Draft PR #109 dibuka. `IN_REVIEW` tidak ada di kosakata; mulai 2026-12-25 draft PR terbuka ditulis `IN_PROGRESS` atau `TESTED`. |
| 2026-12-24 | `CHK-ATOM-001` | `IN_REVIEW` → MERGED_NOT_DEPLOYED | Commit `7e93e96` dan `5df4a2d` masuk `main` lewat merge PR #114 `9d474bb`. |
| 2026-12-24 | `PAY-WH-001` | PROPOSED → MERGED_NOT_DEPLOYED | Commit `7d1d8fa` masuk `main` lewat merge PR #114 `9d474bb`. |
| 2026-12-24 | `SEC-AUTHZ-001`, `SEC-WH-002` | baru → MERGED_NOT_DEPLOYED | PR #110 merged, `325107f`. |
| 2026-12-24 | `VCH-QUOTA-001`, `PTS-CAP-001`, `AFF-PAY-001` | baru → MERGED_NOT_DEPLOYED | PR #114 merged, `9d474bb`. |
| 2026-12-24 | `API-MOB-001` | baru → TESTED | Draft PR #112, CI hijau. |
| 2026-12-24 | `BIZ-REFUND-001` | baru → PROPOSED | Checkpoint `REL-003`. |
| 2026-12-24 | `LEGAL-001` | baru → BLOCKED | Checkpoint `REL-003`. |
| 2026-12-26 | `OPS-BKP-001` | BLOCKED → IN_PROGRESS | Latihan backup dan restore staging LULUS; production belum dijalankan. |
