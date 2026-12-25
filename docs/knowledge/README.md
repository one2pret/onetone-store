# OneTone Engineering Knowledge — Indeks

> Dokumentasi yang telah direview adalah memori proyek untuk developer dan AI agent. Percakapan tidak otomatis tersalin ke GitHub dan tidak menggantikan pemeriksaan source code, CI atau runtime.

## Mulai dari sini

1. [Status terkini](CURRENT_STATUS.md) — status rilis, blocker dan langkah berikutnya.
2. [Checkpoint keamanan rilis PR #102–104](checkpoints/2026-12-08-pr102-104-production-readiness.md) — fakta, keputusan, UAT, bukti, risiko dan handoff.
3. [Keputusan arsitektur dan rilis](DECISIONS.md) — alasan kebijakan yang harus dipertahankan.
4. [Register kerja dan roadmap P0–P4](ROADMAP.md) — item, status, otoritas, dependensi, next action.
5. [Master inventory](MASTER_INVENTORY.md) — repo, branch, PR, workflow, jalur checkout, kontrak API mobile, gap knowledge.
6. [Checkpoint audit master 2026-12-19](checkpoints/2026-12-19-master-audit.md) — temuan terbaru dan handoff.
7. [Checkpoint integritas transaksi 2026-12-24](checkpoints/2026-12-24-transaction-integrity.md) — lima PR kode, urutan merge, handoff.
8. [Aturan agent](../../AGENTS.md) — protokol melanjutkan development dan memperbarui knowledge.
9. [Panduan GitHub audit](../runbooks/production-audit-github-actions-v01.md), [panduan host auditor](../runbooks/production-readiness-auditor-v01.md), dan [gate release terkontrol](../checkout/atomic-voucher-controlled-release.md).
10. [Latihan backup dan restore](../runbooks/backup-restore-rehearsal-v01.md) dan [UAT staging integritas transaksi](../uat/staging-transaction-integrity-v01.md) — langkah operator sebelum dan sesudah deploy staging.

## Pembagian knowledge antar repository

- Repository ini (`onetone-store`) menyimpan dokumentasi teknis web, checkout, deployment, migrasi dan bukti release terkait source code.
- Repository private `one2pret/onetone-mobile` telah memiliki `AGENTS.md` dan `docs/ai/` untuk perubahan Flutter. Jangan duplikasi seluruh riwayat mobile di sini; tautkan milestone relevan.
- Pusat knowledge privat lintas-repo `one2pret/onetone-knowledge` **masih usulan**, belum tersedia/terverifikasi. Ketika dibuat, pindahkan keputusan bisnis lintas aplikasi dan laporan owner yang membutuhkan kerahasiaan ke sana. **Jangan** menganggap isi di repo public ini privat.

## Standar record

Setiap checkpoint harus menyebut tanggal observasi, scope, referensi PR/commit, jenis bukti (GitHub terverifikasi / dilaporkan operator / belum diverifikasi), requirement, keputusan, source code dan test yang relevan, deployment aktual, risiko, owner tindakan, serta next step.

Gunakan ID record stabil agar catatan diperbarui, bukan diduplikasi. Nyatakan `PASS` hanya untuk evidence yang cocok dengan lingkup pengujian. `Merged` tidak berarti `Deployed`; `Running` tidak berarti `Healthy`; `TEST PAID` tidak berarti `LIVE READY`.

## Perlindungan data

Repository ini public. Jangan commit private key, known_hosts dari jaringan privat jika tidak perlu, token, isi env, IP privat, nama pelanggan, order/invoice nyata, screenshot tidak disanitasi, dump database, bukti backup mentah atau laporan WhatsApp internal. Bukti privat tinggal di penyimpanan berizin; file knowledge hanya menyimpan referensi yang aman dipublikasikan.

## Prosedur checkpoint

Permintaan pemicu yang dapat dipakai di ChatGPT/Codex/Herdr:

> Knowledge Checkpoint OneTone: audit percakapan saat ini dan PR/commit terkait, perbarui record existing, bedakan terverifikasi vs laporan operator vs pending, update CURRENT_STATUS dan DECISIONS jika berubah, lalu buat PR dokumentasi untuk review. Jangan deploy, merge, ubah live data atau commit data sensitif.

Checkpoint dibuat melalui branch dan PR, bukan langsung merge ke main. Setelah review, agent baru membaca status dan checkpoint dahulu, kemudian memverifikasi HEAD dan kode nyata sebelum bekerja.
