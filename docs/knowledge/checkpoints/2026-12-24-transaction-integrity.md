# Knowledge Checkpoint — Integritas transaksi Store

- **ID:** `REL-003`
- **Observasi:** 2026-12-24 (UTC), oleh agent atas brief owner.
- **Scope:** rekonsiliasi PR #102–#109, pengamanan aksi admin dan webhook, siklus pembayaran legacy, kontrak API mobile.
- **Jenis bukti:** GitHub API dan source (`GITHUB VERIFIED`); test lokal dengan MySQL 8.0 (`TESTED`). Tidak ada akses VPS, database bersama, dashboard Xendit atau Biteship.
- **Melanjutkan:** [`REL-002`](2026-12-19-master-audit.md).

## 1. Hasil

| PR | ID register | Isi | Status |
| --- | --- | --- | --- |
| [#109](https://github.com/one2pret/onetone-store/pull/109) | `CHK-ATOM-001` | Checkout legacy satu transaksi; kegagalan invoice membatalkan pesanan | Draft, TESTED |
| [#110](https://github.com/one2pret/onetone-store/pull/110) | `SEC-AUTHZ-001`, `SEC-WH-002` | Peran admin, cron, token API, webhook kurir | MERGED_NOT_DEPLOYED (owner merge ke `main` 15:48 UTC, `325107f`) |
| [#111](https://github.com/one2pret/onetone-store/pull/111) | `PAY-WH-001` | Satu layanan penyelesaian pembayaran; memuat #109 dan #110 | Draft, TESTED |
| [#112](https://github.com/one2pret/onetone-store/pull/112) | `API-MOB-001` | Varian, katalog stabil, aturan keranjang, hapus akun | Draft, TESTED |
| [#114](https://github.com/one2pret/onetone-store/pull/114) | `VCH-QUOTA-001`, `PTS-CAP-001`, `AFF-PAY-001` | Batas voucher, poin, payout afiliasi; di atas #111 | Draft, TESTED |

PR #102–#108 sudah merged. Merge #110 memicu workflow build pada `main`, yang hanya menerbitkan image; job deploy staging hanya berjalan lewat dispatch manual, dan `production` tetap `372c671`. Tidak ada deployment, migrasi, perubahan flag, atau perubahan setting pada sesi ini.

## 2. Test

- PR #111: 832 test unit/API; 124 test integrasi MySQL lokal, termasuk callback ganda, balapan PAID/EXPIRED, rollback, dan bayar ulang.
- PR #114: 839 test unit/API; 36 test integrasi MySQL terkait.
- PR #112: 840 test unit/API; alur utama dicek sekali terhadap MySQL lokal.
- Belum ada UAT terhadap Xendit TEST atau Biteship sandbox untuk kelima PR.

## 3. Perilaku yang berubah setelah merge

- Pembayaran untuk pesanan yang sudah batal atau kedaluwarsa tidak menghidupkan pesanan. Uang tercatat di invoice dan log order, lalu ditangani orang.
- Pembatalan ditolak sementara bila Xendit tidak bisa memastikan status invoice.
- Pesanan kedaluwarsa hanya bisa dibuka lagi oleh pelanggan lewat Bayar Ulang, dan ditolak bila voucher atau poin sudah dikembalikan.
- Batas "Maksimal per user" pada voucher umum mulai berlaku.
- Produk dengan varian aktif wajib dipilih variannya di web dan API.

## 4. Handoff

1. Urutan merge: #111 (memuat seluruh commit #109), lalu #114. #112 berdiri sendiri. #109 sendiri konflik dengan `main` pada `pr-checks.yml` dan tidak perlu di-merge terpisah. Pakai merge commit, bukan squash.
2. Setelah merge: UAT staging dengan Xendit TEST dan Biteship sandbox sebelum rencana `REL-PROMO-001`.
3. Pekerjaan kode berikutnya: `OPS-HC-001`, `CI-LOCK-001`.
4. Menunggu owner: `OPS-PROD-001`, `SEC-AUTH-001`, `GOV-BP-001`, `OPS-BKP-001`, `BIZ-REFUND-001`, `LEGAL-001`.

**Commerce LIVE tetap NO-GO** (`D-REL-004`).
