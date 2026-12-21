# Knowledge Checkpoint — Audit master ONETONE (Store + Mobile)

- **ID:** `REL-002`
- **Observasi:** 2026-12-19 (UTC), oleh agent atas permintaan owner (mission brief "ONETONE — Autonomous Engineering & Product Development").
- **Scope:** rekonsiliasi PR/branch/CI `onetone-store` dan `onetone-mobile`, audit source checkout/webhook, kontrak API mobile, gap knowledge, register P0–P4.
- **Jenis bukti:** GitHub API dan source code (`GITHUB VERIFIED`); test lokal tanpa MySQL (`TESTED_LOCAL`). Tidak ada akses VPS, DB, dashboard Xendit atau Biteship. Status runtime production diambil dari checkpoint sebelumnya (`OPERATOR REPORTED`).
- **Melanjutkan:** [`REL-001`](2026-12-08-pr102-104-production-readiness.md). Record ini tidak menggantikan `REL-001`, hanya menambah temuan baru.

## 1. Fakta terverifikasi

1. PR #102–#106 semuanya `merged=true` (detail: [MASTER_INVENTORY](../MASTER_INVENTORY.md#3-pr-prioritas-diverifikasi-ulang-2026-12-19)). Tidak ada PR terbuka di `onetone-store`.
2. `main=acba7ae`, `production=372c671`. `main` 248 ahead / 3 behind `production`.
3. 56 dari 59 branch sudah tercakup di `main`; sisa selisih hanya squash merge PR #53 dan PR #102 di `production`.
4. API branch melaporkan `main` dan `production` tanpa proteksi.
5. Unit/component/action/API test pada `acba7ae`: **94 file, 801 test PASS** (lokal, 2026-12-19). Integration MySQL tidak dijalankan lokal; terakhir hijau di CI run PR #106.
6. Semua endpoint yang dipanggil Flutter ada di `app/api` Store. Flutter tidak memanggil `POST /api/orders`.
7. Repo `one2pret/onetone-knowledge` tidak ada.

## 2. Temuan baru

| ID register | Temuan | Bukti source |
| --- | --- | --- |
| `SEC-CHK-001` | Server Action web `createOrder` dan `POST /api/orders` memakai nilai ongkir dari client untuk total order. Server Action juga tidak membatasi nilai ke bilangan bulat ≥ 0. Kondisi sama di branch `production`. Helper server-trusted (`loadTrustedCheckoutSelection`) sudah ada dan dipakai jalur sandbox, tetapi belum dipakai jalur legacy. | `app/actions/orders.ts`, `app/api/orders/route.ts`, `lib/checkout/fresh-quote-service.ts` |
| `PAY-WH-001` | Webhook Xendit legacy: cek status lalu tulis di beberapa query terpisah; PAID yang datang setelah EXPIRED akan menandai order `packing` padahal stok sudah dikembalikan; EXPIRED setelah PAID mengembalikan stok order yang sudah dibayar; nominal pembayaran tidak dicocokkan; error poin/voucher hanya di-log. | `app/api/webhooks/xendit/route.ts` |
| `SEC-AUTH-001` | `CLAUDE.md` (public) menulis kredensial akun demo dari seed. Perlu dipastikan akun itu tidak ada di production. | `CLAUDE.md` bagian Demo Accounts |
| `GOV-BP-001` | Branch `main`/`production` tanpa proteksi. | GitHub API `branches` |
| `CI-LOCK-001` | Lockfile npm tidak sinkron; dua lockfile. | `.github/workflows/pr-checks.yml` komentar, root repo |

Temuan lama yang tetap berlaku: checkout legacy tidak atomic dan melaporkan sukses saat invoice gagal (`CHK-ATOM-001`), backup/restore belum terbukti, DB preflight belum jalan, matriks UAT Atomic Voucher RC v0.9 masih `UNVERIFIED`, provider LIVE belum diverifikasi.

## 3. Keputusan agent pada sesi ini

- Tidak membuat repo knowledge baru; knowledge teknis tetap di `docs/knowledge/` sesuai `D-KNOW-001`.
- Menambah [`MASTER_INVENTORY.md`](../MASTER_INVENTORY.md) (`INV-001`) dan [`ROADMAP.md`](../ROADMAP.md) (`ROAD-001`) alih-alih membuat semua file yang diminta brief sebagai file kosong. Gap dicatat di inventory bagian 9.
- Task P0 pertama yang dikerjakan: `SEC-CHK-001` di branch `fix/checkout-trusted-shipping-price-v01`, draft [PR #107](https://github.com/one2pret/onetone-store/pull/107) (lokal: 96 file / 829 test PASS). Tidak ada merge, deploy, perubahan staging/production, perubahan setting repo, atau akses provider.

## 4. Status kesiapan

**Commerce LIVE tetap NO-GO** (`D-REL-004`). Tidak ada item audit ini yang mengubah status runtime.

## 5. Handoff

1. Baca [ROADMAP](../ROADMAP.md) untuk urutan kerja dan otoritas tiap item.
2. `SEC-CHK-001` merged ke `main` 2026-12-21 lewat PR #107 (belum deploy). Item kode berikutnya: `CHK-ATOM-001`.
3. Item `OPS-PROD-001`, `SEC-AUTH-001`, `GOV-BP-001`, `OPS-BKP-001` menunggu owner/operator.
4. Perbarui baris register (ID stabil) ketika status berubah; jangan menulis register baru.
