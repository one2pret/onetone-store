# Knowledge Checkpoint — PR #102, #103, #104 dan OneTone Commerce Go-Live

- **ID:** `REL-001`
- **Observasi:** rangkaian percakapan 2026-12-02 s.d. 2026-12-08; checkpoint ditulis 2026-12-08.
- **Project:** OneTone Store (Next.js/MySQL, Xendit, Biteship), terintegrasi dengan Flutter OneTone Mobile.
- **Scope:** keamanan deployment, audit host production, otomasi GitHub Actions, perubahan rencana go-live, pengetahuan untuk agent berikutnya.
- **Klasifikasi:** technical + business release planning.
- **Status:** SOURCE IMPLEMENTED; AUDIT BOOTSTRAP PENDING; COMMERCE LIVE **NO-GO sampai gate lengkap**.
- **Sumber utama:** GitHub PR/commit/workflow dan hasil audit manual yang dilaporkan operator di percakapan. **Ini bukan ekspor otomatis semua chat**.
- **Privasi:** disanitasi untuk repository PUBLIC. Tidak ada password, IP private, kredensial provider, raw data pelanggan, atau full server log.

## 1. Tujuan bisnis / requirement

1. Owner harus bisa menerima demo dan laporan yang objektif: katalog → cart → checkout → pembayaran Xendit → status pesanan → pengemasan → Biteship / pengiriman.
2. Prioritas rilis: **penjualan website LIVE yang aman dahulu**; Android APK menyusul setelah backend yang sama divalidasi. Fitur voucher/poin/affiliate tambahan tidak boleh memperlambat fungsi minimum, tetapi tidak boleh diam-diam menghilangkan/merusak aturan existing.
3. Pengamanan deployment produksi **sebelum** mempromosikan perubahan besar dari `main`.
4. Audit production bisa dijalankan tanpa menyampaikan password/key root kepada AI. Pilihan operasional yang disetujui: GitHub Actions **manual** menggunakan SSH key **khusus audit**, di-review lewat chat.
5. Seluruh development, UAT, screenshot relevan, keputusan, release dan insiden harus mempunyai checkpoint dengan evidence dan bisa dibaca ChatGPT, Codex, Herdr, dan agen lain. Tidak ada klaim chat tersinkron otomatis ke GitHub.

## 2. Bukti dan perubahan kode: PR utama

| PR | Target dan merged UTC | Commit merge | File / fungsi | Dampak yang **tidak** boleh diasumsikan |
| --- | --- | --- | --- | --- |
| [#102](https://github.com/one2pret/onetone-store/pull/102) | `production`, 2026-12-03 02:41:32 | `372c671f26c8c350fc7a6b742fce8869df9a33b9` | `.github/workflows/deploy.yml`; menghapus trigger push branch production dan job deploy lama, menambah PR safety guard | Bukan deploy image aplikasi, migrasi, reset DB atau izin checkout LIVE |
| [#103](https://github.com/one2pret/onetone-store/pull/103) | `main`, 2026-12-04 14:59:51 | `f2ca1b66e7282918d0e503d6142a3477c117a213` | `scripts/production-readiness-audit.sh`, `tests/production-readiness-audit.test.sh`, `.github/workflows/production-audit-static.yml`, `docs/runbooks/production-readiness-auditor-v01.md` | Tidak membuat user SSH / memasang script di VPS; tidak membaca migrasi DB atau provider LIVE |
| [#104](https://github.com/one2pret/onetone-store/pull/104) | `main`, 2026-12-04 15:08:52 | `fb338ff2a5e5ab18aed475e1987be89c6d5d4b77` | `.github/workflows/production-readiness-audit.yml`, `tests/production-audit-workflow.test.sh`, pembaruan `production-audit-static.yml`, `docs/runbooks/production-audit-github-actions-v01.md` | Workflow tersedia di source, belum berarti Environment/secrets/operator setup sudah lengkap atau audit SSH sudah berjalan |

**Audit GitHub checkpoint:** PR ketiganya `merged=true`. Source `main` dan `production` diverged: 240 commit ahead / 3 behind untuk `main` relatif `production` pada pemeriksaan. Catat ini sebagai snapshot, bukan fakta permanen.

### PR #102 — keputusan keamanan rilis

Sebelum PR, workflow production berisi auto-deploy saat branch production di-push. PR #102 hanya mengubah pipeline agar perubahan kode tidak otomatis melakukan SSH/migrasi/recreate production. Keputusan: setiap rilis berikutnya melalui pipeline manual terpisah dengan approval, pinned image digest, preflight DB, backup/restore rehearsal dan rollback teruji. GitHub branch protection/ruleset dan layanan auto-update eksternal perlu diaudit terpisah.

### PR #103 — kemampuan auditor read-only

Script mempunyai guard hostname approved dan Docker socket lokal, membaca metadata dua container, shared network, status health, kapasitas disk, serta bukti keberadaan backup opsional. Script sengaja menandai `db_schema_migrations`, `backup_restore`, `xendit_biteship_live` dan external auto-deploy sebagai **UNVERIFIED** jika bukti lanjutan belum diperiksa.

Konvensi exit: `0` PASS untuk check script; `1` FAIL; `3` UNVERIFIED. Hasil audit script **bukan GO-LIVE**. Guard keselamatan diuji via CI; bukti bootstrap SSH host tetap terpisah.

### PR #104 — audit via GitHub Actions, bukan ChatGPT SSH langsung

Workflow hanya `workflow_dispatch` pada `main`, menggunakan Environment `production-audit`, SSH `auditbot` non-interaktif, dedicated audit-only key, host-key pinning ketat dan penyaringan output. Tidak ada checkout workflow, Docker command, provider API atau database mutation dari runner.

**Environment variables yang direncanakan**: `ONETONE_AUDIT_HOST` (alamat SSH yang independen diverifikasi), `ONETONE_AUDIT_SSH_PORT`, `ONETONE_AUDIT_SETUP_APPROVED` (tetap `false` hingga bootstrap terverifikasi).

**Environment secrets**: `ONETONE_AUDIT_SSH_KEY` (private ED25519 audit-only), `ONETONE_AUDIT_KNOWN_HOSTS` (server host-key line yang fingerprint-nya cocok secara independen). Tidak boleh menggunakan kembali deployment key, password VPS, atau token provider.

Akun `auditbot` di VPS diusulkan dengan `authorized_keys` berisi `restrict,command=...` untuk script root-owned, satu `sudoers` exact command, tanpa keanggotaan grup Docker / root SSH / shell bebas / forwarding. Private key dibuat di workstation operator, public key dipasang pada server, known_hosts didapat dari `ssh-keyscan` **tetapi tidak dipercaya sebelum fingerprint dibandingkan dengan public host key pada VPS**. Setup dan persetujuan Environment memerlukan manusia. ChatGPT bisa memeriksa run link setelah operator memulai job; tidak mendapatkan SSH langsung dari chat.

## 3. Observasi VPS production (laporan operator, 2026-12-04)

Operator menjalankan blok audit manual READ ONLY melalui sesi SSH yang sudah dimiliki. Hasil yang **dilaporkan**, bukan diambil langsung oleh GitHub Actions:

- Identitas server dan lokasi Compose production cocok menurut verifikasi manual operator.
- Container web production running; MySQL 8.0 running dan Docker healthcheck healthy.
- Resource disk/memori masih memiliki ruang pada saat snapshot. Kehadiran Odoo 19 dan monitoring pada VPS bersama berarti audit dan rilis harus menghindari gangguan layanan lain.
- `release-evidence` belum ditemukan pada path pemeriksaan. Ini **bukan** kepastian bahwa backup di tempat lain tidak ada; checksum dan restore rehearsal tidak tersedia.
- Image immutable SHA teramati saat itu, tetapi belum ada verifikasi bahwa aplikasi yang berjalan sama dengan HEAD `main`/checkout terbaru. Tidak ada bukti audit migrations/schema production.

**Hasil:** HOST BASELINE REPORTED OK, namun DB schema / backup restore / LIVE checkout belum terbukti. Bukti raw terminal tetap di percakapan/arsip internal berizin, tidak disalin ke repo public.

## 4. Sistem yang terkait dan status pengujian

### Web checkout legacy dan Atomic Voucher

- Server Action web: `app/actions/orders.ts:createOrder`. Route mobile legacy `POST /api/orders` berbeda. Audit di `docs/checkout-production-preflight-v01.md` mencatat order, order items, shipping, inventory, cart dan invoice belum diperlakukan sebagai satu unit transaksi menyeluruh, serta harga ongkir harus divalidasi terhadap quote server tepercaya.
- Contoh risiko yang ditemukan di source: pembuatan invoice Xendit gagal tetapi jalur checkout lama masih dapat mengembalikan respons sukses order; pembaruan webhook PAID/EXPIRED lama menyentuh beberapa state secara terpisah; perlu kebijakan idempotency/rollback/reconciliation.
- Sandbox Atomic Voucher ada untuk scope TEST; **jangan** menyatakan perbaikannya otomatis mencakup checkout production legacy.
- Pengguna melaporkan satu kasus checkout TEST `PAID`, fulfillment `packing`, redeem voucher dan `online_sale -1`, lalu replay PAID yang tidak membuat efek stok/pembayaran duplikat (**PASS terbatas yang dilaporkan operator**). Jangan klaim seluruh matrix staging PASS dari laporan ini saja.
- Kasus pembayaran `EXPIRED` yang pernah ditampilkan melalui jalur web legacy berbeda dari sandbox atomic. UAT EXPIRED atomic beserta replay/provider evidence penuh **belum dibuktikan PASS**. Source runbook masih menandai gate staging/prod unverified.

### Shipping dan mobile

- Source dan dokumen UAT untuk Biteship TEST tersedia di `docs/uat/`. Booking/tracking TEST tidak membuktikan penagihan, nomor resi, dan pengiriman LIVE.
- Mobile Flutter dikelola di repo private `one2pret/onetone-mobile` (`AGENTS.md`, `docs/ai/`). Beta APK / TEST checkout bukan persetujuan pembayaran production mobile. Periksa status latest repo mobile sebelum mengirim ke owner.

### Rilis database

- `scripts/production-release-preflight.ts` di `main` adalah pemeriksaan koneksi read-only dengan akun DB SELECT-only khusus, memeriksa migrasi/checkpoint/schema. **Jangan menganggap script sudah terpasang atau cocok dengan DB live**, dan jangan menjalankan migrator live untuk mengejar perbedaan jurnal.
- `.github/workflows/release-production.yml` ada di `main` dengan release manual bersyarat; tidak otomatis tersedia sebagai pipeline yang disetujui di branch `production` hanya karena source `main` merged. Butuh rencana promosi selektif dan validasi lingkungan actual.
- Strategi evidence: snapshot konsisten, checksum, disposable restore clone, parity data/schema, rollback app berbasis digest, dan pemisahan pemulihan DB dari rollback binary.

## 5. Keputusan bisnis dan operasional

| ID | Keputusan | Rationale | Status |
| --- | --- | --- | --- |
| `D-REL-001` | Website commerce LIVE didahulukan; APK menyusul | Mempercepat pembuktian nilai bisnis tanpa mengaktifkan dua client berisiko sekaligus | Disetujui sebagai rencana, belum rilis |
| `D-REL-002` | Auto-deploy production lama dihentikan | Menghindari perubahan DB dan app tanpa checkpoint / approval | Diterapkan source, PR #102 |
| `D-REL-003` | Audit host lewat GitHub Actions manual, bukan memberikan password kepada agent | Least privilege, reviewable logs, reproducible checks | Workflow source PR #103–104 selesai; akses host pending |
| `D-REL-004` | GO-LIVE mensyaratkan DB, backup, provider, checkout/webhook, dan E2E order yang terbukti | Menjaga saldo, stok, pembayaran, order, pengiriman | Kebijakan aktif, gate masih pending |
| `D-KNOW-001` | Checkpoint berbasis Markdown/PR dengan evidence, reusable oleh agen lain | Mencegah hilang keputusan / duplikasi pengerjaan | Dokumentasi awal ini |

## 6. Open issues, risks dan acceptance criteria

**P0 — sebelum audit GitHub Actions dijalankan:** operator review merged script, install file root-owned di host yang benar; akun `auditbot` hanya forced command; verify SSH host key; konfigurasi environment reviewer dan secrets khusus audit; flag approval hanya ON setelah semuanya terbukti. Tanpa ini jangan dispatch/claim automasi siap.

**P0 — sebelum checkout LIVE:** original production image/DB identity; canonical journal/schema parity; backup dan restore disposable; exception handling invoice gagal; webhook terminal transition idempotency; stock, voucher, points, affiliate rollback; quote Biteship authoritative; pengalaman admin fulfillment; provider LIVE account/callback/booking readiness dan satu transaksi nyata yang diotorisasi.

**P1 — setelah MVP commerce:** Android signed beta/live UAT, distribusi APK dan Play Internal Testing, integrasi Odoo bila scope bisnis telah disepakati, monitoring transaksi dan panduan operasional owner.

**Tidak boleh dinyatakan selesai hanya karena:** PR merged, Actions job hijau tanpa SSH audit, container running, homepage 200, Xendit redirect terbuka, atau satu PAID TEST sukses.

## 7. Handoff untuk ChatGPT / Codex / Herdr

1. Baca [CURRENT_STATUS](../CURRENT_STATUS.md), [DECISIONS](../DECISIONS.md) dan checkpoint ini.
2. Periksa HEAD `main`, `production`, status PR #102–104 dan workflow/runs terbaru; jangan menjadikan angka commit sebagai status abadi.
3. Lanjutkan secara **read-only** dengan bukti hasil Actions setelah operator bootstrap. Jangan meminta password/root key dan jangan langsung SSH ke VPS menggunakan agent.
4. Perluas `Production DB Preflight v0.2` secara terpisah (SELECT-only, database identity). Uji via disposable clone; PR fokus terpisah.
5. Susun laporan owner ringkas berisi apa yang sudah berhasil, mana yang masih `HOLD`, dan langkah persetujuan live. Hindari klaim marketing bahwa siap transaksi sebelum E2E live sign-off.
6. Ketika keputusan berubah atau UAT baru tersedia, **perbarui record `REL-001` ini** dan status, bukan menulis checkpoint baru yang bertentangan.

## 8. Link bukti yang dapat diakses

- PR #102: https://github.com/one2pret/onetone-store/pull/102
- PR #103: https://github.com/one2pret/onetone-store/pull/103
- PR #104: https://github.com/one2pret/onetone-store/pull/104
- Source auditor: `scripts/production-readiness-audit.sh`
- GitHub audit: `.github/workflows/production-readiness-audit.yml`
- Runbook manual/Herdr: `docs/runbooks/production-readiness-auditor-v01.md`
- Runbook GitHub Actions: `docs/runbooks/production-audit-github-actions-v01.md`
- Checkout read-only hardening: `docs/checkout-production-preflight-v01.md`
- Atomic Voucher release gate: `docs/checkout/atomic-voucher-controlled-release.md`
- Sandbox Xendit TEST ledger: `docs/uat/xendit-test-webhook-ledger-sync-v01.md`
- Mobile knowledge: https://github.com/one2pret/onetone-mobile/tree/main/docs/ai (private, authorized readers only)

**Provenance note:** PR/branch/code facts were verified against GitHub. User-reported host measurements and TEST UAT have **not** been independently replayed by the assistant. The private conversation and credentials are not mirrored by this file.
