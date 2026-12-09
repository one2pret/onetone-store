# OneTone — keputusan rilis dan knowledge yang harus dipertahankan

**Tanggal peninjauan:** 2026-12-08. Ini bukan daftar semua keputusan proyek. Perluas hanya ketika ada evidence baru dan perbarui ID existing alih-alih membuat keputusan yang bertentangan.

## D-REL-001 — Web commerce first, mobile follows

- **Status:** Keputusan roadmap, belum deployment.
- **Keputusan:** Prioritaskan alur pelanggan website `catalog → cart → checkout → Xendit LIVE → admin packing → Biteship LIVE`; rilis APK pembelian sesudah API dan auth perangkat tervalidasi.
- **Alasan:** Proof-of-value bagi owner melalui satu alur E2E sebelum menambah platform.
- **Batas:** Voucher, membership dan affiliate optional untuk rilis awal hanya bila bisa dimatikan aman dan aturan existing tidak rusak; bukan izin menghapus data/entitlement pelanggan.
- **Evidence:** checkpoint `REL-001`; source checkout web dan mobile harus diverifikasi mandiri.

## D-REL-002 — Production deployment cannot be implicit

- **Status:** Source implemented pada [PR #102](https://github.com/one2pret/onetone-store/pull/102).
- **Keputusan:** `push` ke `production` tidak lagi memanggil legacy deploy/migrator otomatis.
- **Gates:** Approval manusia, build immutable digest, pemetaan DB schema, backup dan restore rehearsal, smoke tests, rollback eksplisit.
- **Risiko residual:** External cron/Watchtower/auto-pull, GitHub environment protection dan release workflow baru bukan bagian dari bukti PR #102.

## D-REL-003 — Safe production audit through GitHub Actions

- **Status:** Source implemented [PR #103](https://github.com/one2pret/onetone-store/pull/103) dan [PR #104](https://github.com/one2pret/onetone-store/pull/104); bootstrap runtime unverified.
- **Keputusan:** Agent tidak memperoleh password/root SSH atau Docker socket. Operator memasang root-owned auditor dengan hostname pin, audit-only SSH user, ED25519 dedicated key, `authorized_keys` forced command, `sudoers` exact command, pinned host fingerprint, GitHub Environment `production-audit` dan manual run.
- **Batas:** `ONETONE_AUDIT_SETUP_APPROVED` tetap `false` sebelum semua guard terbukti. Workflow hanya laporan read-only; tidak memodifikasi database atau melakukan pembayaran.
- **Evidensi:** workflow, tests, dan runbook di repository; hasil sukses menjalankan audit melalui SSH belum tercatat dalam checkpoint.

## D-REL-004 — Business GO / NO-GO based on evidence

- **Status:** Kebijakan operasional berlaku, acceptance masih pending.
- **Keputusan:** Tidak klaim LIVE siap sebelum berhasil: audit database SELECT-only dan schema/journal parity; backup restore di isolated clone; checkout dan webhook idempotency; state stock/voucher/points/invoice konsisten; pembayaran TEST lengkap; provider Xendit/Biteship LIVE terverifikasi; satu order dan pengiriman nyata yang disetujui; rollback dan monitoring.
- **Tidak cukup:** PR merged, aplikasi `running`, Actions PASS, sandbox PAID sekali atau URL pembayaran berhasil dibuka.

## D-REL-005 — Backup + restore rehearsal before production DB preflight

- **Status:** Disetujui owner 2026-12-09.
- **Keputusan:** Backup production dan restore rehearsal di container sekali-pakai tanpa network dikerjakan sebelum DB preflight v0.2.
- **Alasan:** DB production berisi data nyata dan belum ada bukti backup. DB preflight memerlukan pembuatan user MySQL read-only (perubahan pada `mysql.user`), yang sebaiknya dilakukan setelah backup terbukti dapat di-restore.
- **Batas:** Backup yang berhasil di-restore menutup check `backup_restore`, bukan izin deployment atau migrasi.

## D-KNOW-001 — GitHub documentation and AI agent continuity

- **Status:** Knowledge checkpoint dalam PR dokumentasi; pusat private lintas-repo belum disiapkan.
- **Keputusan:** Agent membaca `AGENTS.md`, `docs/knowledge/CURRENT_STATUS.md`, checkpoint dan keputusan; memeriksa real code/PR/runtime sebelum mengedit; setiap perubahan UAT/risiko/keputusan memperbarui record lama dengan evidence.
- **Data:** Repository `onetone-store` public, jadi hanya data disanitasi yang boleh masuk. Rekaman internal, percakapan owner, credential, screenshot sensitif, raw output server dan financial data disimpan pada repository/arsip private berizin ketika tersedia.
- **Batas:** ChatGPT conversation tidak disinkronkan otomatis ke GitHub. Knowledge checkpoint merupakan tindakan eksplisit dan harus melalui PR/review.

## Perubahan keputusan

Jika keputusan diganti: tandai status `superseded` dan tautkan keputusan baru; jangan menghapus alasan, bukti dan risiko lama. Persetujuan owner untuk LIVE harus dilacak sebagai bukti yang terpisah dari keputusan engineer.
