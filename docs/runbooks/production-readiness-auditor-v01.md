# OneTone Production Readiness Auditor v0.1 — Host snapshot read-only

**Status:** Kandidat PR; tidak melakukan deployment. Script: `scripts/production-readiness-audit.sh`.

## Tujuan dan batas

Audit awal VPS production yang membantu menentukan apakah audit database lanjut boleh dijalankan. Ini **bukan** persetujuan go-live, bukan pengganti backup/restore rehearsal, dan bukan audit transaksi Xendit/Biteship LIVE.

Boleh membaca: identitas hostname yang telah disetujui, keberadaan Compose file, metadata dua container Docker, kesehatan MySQL dari Docker healthcheck, keberadaan network bersama, penggunaan disk, dan keberadaan file backup (opsional). Output hanya klasifikasi dan fingerprint image pendek.

**Tidak boleh:** SSH ke host lain; mengunduh kode; membaca `.env.app` / environment container / Docker logs; menjalankan `docker exec`, `docker compose up`, migrasi, restart, DML/DDL, panggilan Xendit/Biteship, atau menyalin kredensial ke chat/CI. Script memaksa socket Docker **lokal**, menolak `DOCKER_HOST` dan `DOCKER_CONTEXT`, serta berhenti jika hostname tidak cocok.

Kode exit: **1 = FAIL**, **3 = UNVERIFIED** (wajar pada fase ini karena histori DB/restore/provider sengaja tidak dibaca), **0 = PASS** (hanya bila seluruh check yang ditentukan telah diverifikasi).

## Periksa PR dan jalankan pertama kali secara manual

1. Review dan merge hanya setelah pemeriksaan PR/CI PASS. Target PR adalah `main`, **bukan** `production`. Jangan menjalankan kode langsung dari branch PR yang belum disetujui.
2. Gunakan koneksi SSH admin yang sudah Anda miliki ke VPS production. Pastikan hostname production melalui jalur terpisah dari staging. Host staging yang diketahui: `vm-7-242-ubuntu`, **dilarang** menjalankan audit production.
3. Salin **file auditor dari commit yang sudah direview** ke VPS melalui mekanisme pengelolaan server Anda. Jangan menjalankan `curl ... | bash`. Simpan sementara di direktori terkontrol dan lakukan `bash -n` serta review hash file.
4. Bootstrap sekali oleh operator, di production, **setelah source ditinjau**:

```bash
# Contoh: file hasil transfer terverifikasi di /tmp/production-readiness-audit.sh
sudo install -o root -g root -m 0755 /tmp/production-readiness-audit.sh \
  /usr/local/sbin/onetone-production-readiness-audit.sh
sudo mkdir -p /etc/onetone
hostname -s | sudo tee /etc/onetone/approved-production-host >/dev/null
sudo chown root:root /etc/onetone/approved-production-host
sudo chmod 0444 /etc/onetone/approved-production-host

# Pertama kali jalankan di terminal admin produksi.
sudo /usr/local/sbin/onetone-production-readiness-audit.sh
```

**Kewaspadaan:** pastikan Anda benar-benar berada pada VPS production saat menulis file identitas. Jangan membuat file identitas ini di staging. `sudo` di atas hanya untuk instalasi/verifikasi lokal oleh operator, bukan memberikan password kepada AI.

## Herdr / Codex: jalur yang paling direkomendasikan

Setelah manual audit berhasil dan output sesuai ekspektasi, buat user Linux khusus misalnya `auditbot` tanpa akses login interaktif normal. Beri **satu** SSH public key khusus untuk audit yang dibatasi `authorized_keys`:

```text
restrict,command="sudo -n /usr/local/sbin/onetone-production-readiness-audit.sh" ssh-ed25519 <PUBLIC_KEY_YANG_SAH> onetone-prod-audit
```

Pengaturan `sudoers` harus menggunakan `visudo` dan hanya memperbolehkan **perintah persis**:

```text
auditbot ALL=(root) NOPASSWD: /usr/local/sbin/onetone-production-readiness-audit.sh
```

Jangan masukkan `auditbot` ke grup `docker`; akses langsung ke Docker socket setara risiko root. Script milik root tidak boleh writable oleh `auditbot`, dan direktori pemilik script serta konfigurasi hostname harus terproteksi. Pemasangan akun, SSH public key, sudoers, firewall dan host-key pinning dilakukan operator berwenang. Jika kebijakan perusahaan melarang sudo sekalipun satu command, jalankan audit hanya melalui admin dan jangan membuat akun agent dulu.

Di Mac/Herdr, simpan **private key hanya di SSH Agent/Keychain**, bukan ke repo atau chat. Buat alias `onetone-prod-audit` di `~/.ssh/config` memakai HostName production yang telah diverifikasi, User `auditbot`, IdentityFile khusus, dan `StrictHostKeyChecking yes`. Pertama verifikasi host fingerprint lewat jalur independen.

Setelah diatur, satu-satunya perintah yang boleh dieksekusi Herdr:

```bash
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes onetone-prod-audit
```

Contoh instruksi untuk Herdr:

> Audit OneTone production dalam mode read-only. Gunakan hanya alias SSH `onetone-prod-audit`, jalankan satu perintah di atas, dan tampilkan check/status tanpa environment, token, password atau data pribadi. Jangan melakukan tindakan perbaikan otomatis, SQL, Docker mutations, SSH interaktif, atau deployment. Jika exit 1/3, hasil tetap menjadi laporan dan berhenti.

Catatan: implementasi ini memberikan **akses hanya pada output auditor**, bukan akses SSH production yang bebas kepada ChatGPT. Untuk audit lebih lengkap lewat GitHub Actions, perlu workflow terpisah dengan environment approval, SSH key audit khusus dan pengamanan eksekusi.

## Batas fase 1 sebelum go-live

- `db_schema_migrations`: UNVERIFIED sampai ada akun database khusus SELECT-only, preflight skema yang dipatok ke database production yang benar, serta bukti riwayat migrasi.
- `backup_restore`: UNVERIFIED meskipun file backup ada; harus uji restore di host/DB disposable dan checksum.
- `xendit_biteship_live`: UNVERIFIED sampai verifikasi dashboard provider dan transaksi LIVE terkontrol (dengan approval).
- `external_auto_deploy`: UNVERIFIED sampai audit cron, Watchtower, hook deployment dan registry tags.
- Semua deployment dan pembayaran nyata dilarang oleh fase ini. Hasil audit bukan sinyal untuk menjalankan migrator pada database production.

## Langkah berikutnya

Setelah operator mengirim output tanpa rahasia, klasifikasikan tiap temuan menjadi PASS/WARNING/FAIL dan buat **Production DB SELECT-only Preflight v0.2** serta **backup/restore rehearsal** pada salinan terisolasi. Baru kemudian putuskan delta kode checkout minimum, rilis manual berbasis digest, dan satu transaksi LIVE yang disetujui.
