# ONETONE — Master Development Register dan Roadmap P0–P4

- **ID:** `ROAD-001`
- **Disusun:** 2026-12-19 dari audit `INV-001` dan checkpoint `REL-001`/`REL-002`.
- **Aturan:** perbarui baris yang ada (ID stabil), jangan buat register baru. Status memakai kosakata: `PROPOSED`, `IN_PROGRESS`, `IMPLEMENTED_LOCAL`, `TESTED`, `UAT_PASS`, `STAGING_VERIFIED`, `MERGED_NOT_DEPLOYED`, `PRODUCTION_INSTALLED`, `PRODUCTION_VERIFIED`, `HOLD`, `BLOCKED`.
- **Otoritas:** GREEN = agent boleh mandiri (branch, test, draft PR). YELLOW = perlu konfirmasi owner. RED = perlu persetujuan eksplisit owner.

## Prioritas

- **P0** — keamanan transaksi, integritas data, atau blocker go-live. Dikerjakan sebelum fitur baru.
- **P1** — gate rilis dan keandalan operasional.
- **P2** — kelengkapan produk menuju soft launch.
- **P3** — perbaikan proses dan maintainability.
- **P4** — fitur bisnis yang ditunda.

## Register

| ID | P | Repo | Item | Status | Otoritas | Dependensi / blocker | Next action |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `SEC-CHK-001` | P0 | store | Ongkir di checkout legacy (Server Action web dan `POST /api/orders`) dibaca dari client, bukan dari quote server. Sama di source `main` dan `production`. | MERGED_NOT_DEPLOYED — [PR #107](https://github.com/one2pret/onetone-store/pull/107) merged ke `main` 2026-12-21 (`0137ae6`); belum di staging/production | GREEN untuk PR; deploy RED | Promosi ke `production` mengikuti `REL-PROMO-001` | UAT staging jalur web dan `POST /api/orders` (tarif benar sukses, harga diubah 409, alamat tanpa koordinat 422) setelah owner menyetujui deploy staging. |
| `OPS-PROD-001` | P0 | store/VPS | Pastikan apakah checkout website production saat ini dapat diakses publik dan memakai Xendit LIVE. Jika ya, `SEC-CHK-001` berlaku pada transaksi nyata. | PROPOSED | YELLOW (cek operator), RED (mematikan checkout) | Akses dashboard Xendit dan VPS oleh owner | Owner memeriksa key mode Xendit production dan apakah halaman checkout aktif. |
| `SEC-AUTH-001` | P0 | store/VPS | `CLAUDE.md` di repo public menyebut akun demo dengan password default dari seed. Pastikan seed tidak pernah dijalankan di production, atau akun itu tidak ada/diganti. | PROPOSED | YELLOW (cek DB read-only oleh operator) | — | Operator memeriksa keberadaan akun demo di DB production; agent merapikan `CLAUDE.md` di PR terpisah. |
| `OPS-BKP-001` | P0 | VPS | Backup + restore rehearsal production (`D-REL-005`). | BLOCKED | RED | Akses VPS operator | Operator menjalankan backup, checksum, restore ke container tanpa network, cocokkan jumlah baris. |
| `OPS-DBP-001` | P0 | store/VPS | Production DB Preflight v0.2 SELECT-only. | BLOCKED | RED | `OPS-BKP-001` | Setelah backup terbukti, buat user read-only dan jalankan preflight. |
| `CHK-ATOM-001` | P0 | store | Checkout legacy belum satu transaksi; kegagalan invoice tetap dilaporkan sukses. | TESTED — draft [PR #109](https://github.com/one2pret/onetone-store/pull/109) | GREEN untuk PR; merge YELLOW; deploy RED | `SEC-CHK-001` | Masuk lewat PR #111, yang memuat seluruh commit PR #109; PR #109 sendiri konflik dengan `main` pada `pr-checks.yml`. Lalu UAT staging. |
| `PAY-WH-001` | P0 | store | Siklus pembayaran Xendit legacy (webhook, sinkronisasi halaman, cron, batal, bayar ulang) belum atomic dan belum punya penjagaan transisi terminal serta cek nominal. | TESTED — draft [PR #111](https://github.com/one2pret/onetone-store/pull/111) | GREEN untuk PR; merge dan konfigurasi webhook YELLOW; deploy RED | — (branch PR #111 sudah memuat PR #109) | Setelah merge: UAT staging Xendit TEST untuk PAID, EXPIRED, replay, batal, dan bayar ulang. |
| `SEC-AUTHZ-001` | P0 | store | Pemeriksaan peran pada Server Action admin dan aktor audit log diperketat; cron dan token API menolak bila secret tidak terpasang. | MERGED_NOT_DEPLOYED — [PR #110](https://github.com/one2pret/onetone-store/pull/110) merged ke `main` 2026-12-24 (`325107f`) | deploy RED | — | Promosi ke `production` mengikuti `REL-PROMO-001`. |
| `SEC-WH-002` | P0 | store | Webhook kurir hanya menjadi pemicu; status dibaca ulang dari Biteship dan diterapkan dalam satu transaksi. | MERGED_NOT_DEPLOYED — [PR #110](https://github.com/one2pret/onetone-store/pull/110) merged ke `main` 2026-12-24 (`325107f`) | deploy RED | — | UAT dengan Biteship sandbox setelah merge. |
| `API-MOB-001` | P1 | store | Kontrak API mobile: varian, urutan katalog tetap, aturan keranjang bersama, hapus akun lengkap. | TESTED — draft [PR #112](https://github.com/one2pret/onetone-store/pull/112) | GREEN untuk PR; merge YELLOW; deploy RED | — | Owner review dan merge; mobile memakai field baru. |
| `VCH-QUOTA-001` | P1 | store | Voucher bersama: batas per pengguna belum ditegakkan dan kuota baru dihitung saat lunas. | TESTED — draft [PR #114](https://github.com/one2pret/onetone-store/pull/114) | GREEN untuk PR; merge YELLOW; deploy RED | PR #111 | Owner memeriksa nilai "Maksimal per user" voucher aktif, lalu review dan merge. |
| `PTS-CAP-001` | P1 | store | Penukaran poin melebihi nilai belanja tetap memotong semua poin; nilai pecahan dan total 0 belum ditangani. | TESTED — draft [PR #114](https://github.com/one2pret/onetone-store/pull/114) | GREEN untuk PR; merge YELLOW; deploy RED | PR #111 | Owner review dan merge. |
| `AFF-PAY-001` | P1 | store | Permintaan payout afiliasi belum menghitung saldo di dalam transaksi yang sama. | TESTED — draft [PR #114](https://github.com/one2pret/onetone-store/pull/114) | GREEN untuk PR; merge YELLOW; deploy RED | PR #111 | Owner review dan merge. |
| `BIZ-REFUND-001` | P1 | store | Kebijakan pembatalan pesanan yang sudah dibayar: refund, poin, voucher. Saat ini manual. | PROPOSED | owner | Keputusan bisnis | Owner menetapkan aturan; agent mengimplementasikan. |
| `LEGAL-001` | P2 | store | Halaman kebijakan privasi dan penghapusan akun untuk syarat Google Play. | BLOCKED | owner | Identitas usaha dan kontak resmi | Owner memberi data; agent menyusun draf halaman. |
| `GOV-BP-001` | P1 | store | `main` dan `production` tidak terproteksi menurut API branch. | PROPOSED | YELLOW (setting repo oleh owner) | — | Owner mengaktifkan ruleset: wajib PR + CI hijau, blok force-push/delete. |
| `OPS-HC-001` | P1 | store | Container app production tanpa healthcheck; `external_auto_deploy` belum diaudit. | PROPOSED | GREEN untuk PR compose; deploy RED | — | PR kecil healthcheck `docker-compose.prod.yml`; operator audit cron/watchtower. |
| `VCH-RC-001` | P1 | store | Atomic Voucher RC v0.9: seluruh matriks UAT staging `UNVERIFIED`. | BLOCKED | RED (staging data) | Backup/restore rehearsal staging | Operator menyediakan backup staging; jalankan clone rehearsal lalu matriks UAT. |
| `REL-PROMO-001` | P1 | store | Promosi `main` → `production` (248 ahead / 3 behind) belum direncanakan per delta. | PROPOSED | RED | `OPS-BKP-001`, `OPS-DBP-001`, `SEC-CHK-001` | Susun daftar delta per area dan rencana rilis digest via `release-production.yml`. |
| `SHP-LIVE-001` | P1 | store | Biteship LIVE: booking/AWB/tracking produksi belum diuji (hanya sandbox). | PROPOSED | RED (kredensial LIVE) | `CHK-ATOM-001` | Rancang alur booking production dengan gate, UAT sandbox dulu. |
| `CI-LOCK-001` | P1 | store | `package-lock.json` tidak sinkron, ada `pnpm-lock.yaml` dan `pnpm-workspace copy.yaml`. | PROPOSED | GREEN | — | PR terpisah: pilih satu package manager, perbaiki lockfile, CI pakai install yang reproducible. |
| `MOB-UAT-001` | P2 | mobile | Production beta APK: login/cart belum lulus UAT perangkat. | HOLD | GREEN untuk dokumentasi | Owner + perangkat | Jalankan UAT `PRODUCTION_BETA_V01_UAT.md`. |
| `MOB-CHK-001` | P2 | mobile | Checkout production di Android. | BLOCKED | RED | `SEC-CHK-001`, `CHK-ATOM-001`, `PAY-WH-001` | Tunggu checkout backend aman. |
| `MOB-PLAY-001` | P2 | mobile | Keputusan akun Play Console (perusahaan/pribadi). | HOLD | owner | Keputusan bisnis | Owner memutuskan. |
| `MOB-PR-001` | P3 | mobile | PR lama #2, #5, #10, #26 kemungkinan sudah digantikan PR lain. | PROPOSED | YELLOW (menutup PR) | — | Owner konfirmasi lalu tutup. |
| `REPO-BR-001` | P3 | store | 57 branch lama sudah tercakup di `main`. | PROPOSED | YELLOW (hapus branch) | — | Owner konfirmasi lalu hapus. |
| `DOC-001` | P3 | store | `CLAUDE.md` sprint usang (Juli 2026), README produk perlu sinkron dengan knowledge. | PROPOSED | GREEN | `SEC-AUTH-001` | PR dokumentasi. |
| `KNOW-001` | P3 | knowledge | Repo private `onetone-knowledge` untuk keputusan bisnis dan bukti privat. | PROPOSED | YELLOW (membuat repo) | — | Owner memutuskan apakah dibuat. |
| `MON-001` | P3 | VPS | Monitoring transaksi (error checkout, webhook gagal, invoice pending). | PROPOSED | YELLOW | Soft launch | Rancang alert minimal. |
| `BIZ-PPOB-001` | P4 | store | PPOB dan seller onboarding. | HOLD (ditunda, `CLAUDE.md` Phase 5+) | owner | MVP selesai | — |

## Urutan eksekusi yang diusulkan

1. **Sekarang (owner):** review dan merge PR #111 (memuat #109), lalu #114; #112 berdiri sendiri. #110 sudah merged. Pakai merge commit, bukan squash, supaya PR bertumpuk tetap bersih. Berikutnya (GREEN, agent): `OPS-HC-001`, `CI-LOCK-001`.
2. **Paralel (owner/operator):** `OPS-PROD-001`, `SEC-AUTH-001`, `GOV-BP-001`, lalu `OPS-BKP-001` → `OPS-DBP-001`.
3. **Setelah P0 kode merged:** UAT staging (Xendit TEST, Biteship sandbox) untuk jalur web yang sudah diperkuat, lalu `VCH-RC-001`.
4. **Rilis terkendali:** `REL-PROMO-001` dengan digest, backup hash, rehearsal hash dan approval owner. Satu transaksi LIVE terkontrol.
5. **Mobile:** `MOB-UAT-001` → `MOB-CHK-001` setelah backend lulus.

Tidak ada item di register ini yang berarti izin deploy atau perubahan production.
