# CURRENT STATUS — OneTone Commerce Production Readiness

**Diperbarui:** 2026-12-08 (checkpoint dokumentasi); **source GitHub diverifikasi:** `main=fb338ff2a5e5ab18aed475e1987be89c6d5d4b77`, `production=372c671f26c8c350fc7a6b742fce8869df9a33b9`, sebelum PR knowledge ini. Status runtime bukan dibaca langsung oleh agent.

## Kesimpulan operasional

**NO-GO untuk menyatakan checkout/pembayaran/pengiriman LIVE siap dirilis secara umum.** Gate keselamatan CI/CD dasar sudah maju, tetapi kesiapan database, backup teruji, integritas checkout production, provider LIVE, dan transaksi uji terkontrol belum dibuktikan secara menyeluruh. Jangan menyamakan green audit CI dengan izin penjualan.

| Area | Status | Dasar |
| --- | --- | --- |
| Hentikan legacy auto-deploy production | **SOURCE PASS** | [PR #102](https://github.com/one2pret/onetone-store/pull/102) merged ke `production`. |
| Script host auditor read-only | **SOURCE PASS** | [PR #103](https://github.com/one2pret/onetone-store/pull/103) merged ke `main`; script, static tests dan runbook ada. Belum membuktikan instalasi di VPS. |
| Workflow GitHub Actions auditor manual | **SOURCE PASS** | [PR #104](https://github.com/one2pret/onetone-store/pull/104) merged ke `main`; memerlukan Environment `production-audit`, forced-command SSH, key khusus, host key pin dan approval. Tidak ada bukti workflow sukses menjalankan host audit melalui SSH dalam checkpoint ini. |
| VPS production, app, DB dan resource | **OPERATOR REPORTED, INITIAL PASS** | Audit manual user bertanggal 2026-12-04: app running, MySQL healthy, sumber daya memadai saat itu. Tidak membuktikan health checkout. Data identitas server rinci disimpan di kanal privat, bukan repo ini. |
| Backup/restore production | **UNVERIFIED** | Direktori release-evidence yang diharapkan tidak ditemukan saat audit manual; backup di tempat lain belum disangkal/dibuktikan; restore rehearsal belum tersedia. |
| Riwayat migrasi dan parity DB production | **UNVERIFIED** | Butuh readonly DB identity dan pemeriksaan jurnal/checkpoint/schema sebelum keputusan migrasi. |
| Xendit TEST, replay PAID | **OPERATOR-REPORTED PASS TERBATAS** | Pengguna sebelumnya melaporkan transaksi sandbox dan replay PAID tunggal, tanpa pergerakan stok tambahan. Cocokkan ulang dengan bukti DB/provider TEST sebelum sign-off matriks resmi. |
| Atomic voucher EXPIRED / replay | **UAT NOT VERIFIED** | Provider-backed EXPIRED dan replay lengkap belum dibuktikan selesai untuk rangkaian kandidat. |
| Xendit dan Biteship LIVE | **UNVERIFIED** | Aktivasi kredensial, webhook delivery, booking kurir, refund/expiry, dan order fulfillment nyata memerlukan UAT/approval tersendiri. |
| Checkout production web + API | **HARDENING REQUIRED** | Jalur lama punya transaksi terpisah, pricing/stock dan invoice failure risks; lihat [audit checkout](../checkout-production-preflight-v01.md). |
| Mobile production transactions | **NOT APPROVED** | Read-only beta bukan bukti checkout Android LIVE; cek status saat ini langsung pada repo private `one2pret/onetone-mobile`. |

## Status branch dan deployment

- `main` dan `production` **diverged**, bukan sekadar tertinggal satu PR. Perbandingan pada checkpoint menunjukkan `main` 240 commit ahead dan 3 behind relatif `production`. **Jangan mass-merge main → production** tanpa audit delta dan rencana migrasi/rollback.
- PR #102 masuk ke branch `production`; PR #103–104 masuk ke `main`. Tidak ada bukti bahwa tiga PR ini mengganti image aplikasi yang sedang berjalan atau mengaktifkan pembayaran LIVE.
- Dokumentasi historis `docs/checkout/go-live-readiness-review.md` bertanggal November; beberapa klaimnya tentang auto-deploy production sudah superseded oleh PR #102. Gunakan checkpoint ini dan HEAD aktual untuk status terbaru.

## Pekerjaan berikutnya (urut dan dengan approval)

1. **Selesaikan bootstrap auditor** pada VPS melalui operator: pasang script root-owned hasil review, akun `auditbot` tanpa Docker-group, forced-command SSH, dedicated ED25519 key dan pinned server host key; Environment `production-audit` dibatasi `main` dengan reviewer jika tersedia. `ONETONE_AUDIT_SETUP_APPROVED` harus `false` sampai selesai.
2. **Jalankan GitHub Actions audit** manual dari `main`. Simpan hanya status/status code dan GitHub run URL. Exit code 3 = UNVERIFIED, bukan lulus go-live. Jangan memasukkan private key ke chat.
3. **Production DB Preflight v0.2**: pemeriksaan SELECT-only atas riwayat migrasi, checkpoint dan skema; snapshot sumber dan clone disposable. Tidak menjalankan migrator terhadap DB production.
4. **Backup + restore rehearsal** dengan checksum dan penilaian kompatibilitas aplikasi lama/baru serta prosedur rollback; pisahkan otorisasi backup dari deployment.
5. **Checkout hardening** web dan API: trusted quote, inventori/stock & voucher/points transactional consistency, order/invoice recovery, Xendit PAID/EXPIRED idempotency, Biteship booking/tracking. UAT TEST pada staging.
6. **Controlled release** manual dengan immutable image digest, environment approval, smoke checks, lalu hanya setelah owner mengizinkan: satu order/pembayaran dan pengiriman LIVE yang terkontrol.
7. **Soft launch website dahulu**, mobile rollout setelah API/checkout auth dan perangkat Android lulus UAT; terbitkan laporan owner berbasis evidence.

## Cara agent melanjutkan

Baca [checkpoint PR #102–104](checkpoints/2026-12-08-pr102-104-production-readiness.md), [keputusan](DECISIONS.md), [runbook GitHub audit](../runbooks/production-audit-github-actions-v01.md), lalu periksa HEAD/CI/run terbaru. Jangan mengasumsikan akun, Environment secrets, SSH, backup dan uji provider sudah dipasang. Beri pembuktian terpisah untuk `code merged`, `runtime running`, `tested` dan `business approved`.

**Pemilik operasi:** operator VPS dan pemilik repo (manusia) untuk SSH/bootstrap, GitHub Environment dan persetujuan produksi; agent hanya mengusulkan/mengaudit perubahan dan melaporkan evidence.
