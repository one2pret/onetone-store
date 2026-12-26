# Latihan backup dan restore database v0.1

- **Register:** `OPS-BKP-001`, keputusan [`D-REL-005`](../knowledge/DECISIONS.md)
- **Status:** dijalankan di staging 2026-12-26, LULUS (lihat [Riwayat latihan](#riwayat-latihan)). Belum dijalankan di production.
- **Dijalankan oleh:** operator dengan akses SSH dan Docker di host terkait.

Latihan ini membuktikan bahwa sebuah backup benar-benar bisa dipulihkan: dump terenkripsi, checksum, restore ke container sekali pakai tanpa jaringan, lalu pencocokan jumlah baris dan isi tiap tabel. Database asal hanya dibaca.

## Otorisasi

| Target | Izin | Catatan |
| --- | --- | --- |
| Staging | YELLOW, konfirmasi owner | Kerjakan lebih dulu, sebagai latihan. |
| Production | RED, persetujuan tertulis owner untuk backup ini saja | Izin backup bukan izin deploy, migrasi, atau restore ke production. |

Berhenti jika salah satu pemeriksaan gagal. Jangan menjalankan `docker compose down -v`, menghapus volume, atau me-restore ke database asal. Dump berisi data pelanggan: jangan commit, jangan tempel ke chat atau PR, dan jangan pindahkan tanpa enkripsi.

## 1. Pilih target dan periksa host

Jalankan semua langkah dalam **satu sesi `bash`** yang sama, sebagai user yang boleh memakai Docker. Jalankan blok satu per satu dan baca hasilnya sebelum lanjut. Variabel dan fungsi hilang bila koneksi SSH putus, jadi sebaiknya jalankan di dalam `tmux` atau `screen`.

| Variabel | Staging | Production |
| --- | --- | --- |
| `SRC` | `onetone-db` | `onetone-db-prod` |
| `BASE` | `/opt/onetone-store` | `/opt/apps/onetone-store` |

Nama container production diambil dari `docker-compose.prod.yml` dan skrip auditor. Dokumen lama menyebut `onetone-db`. Cocokkan dengan `docker ps` dan label Compose di bawah sebelum lanjut.

```bash
set -uo pipefail
umask 077
SRC=onetone-db
BASE=/opt/onetone-store
DB=onetone_db
CLONE=onetone-rehearsal-db
CLONE_DB=onetone_rc_clone_latihan
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$BASE/backups/$STAMP"
mkdir -p "$WORK"
```

```bash
docker inspect --format 'compose={{index .Config.Labels "com.docker.compose.project.config_files"}} health={{.State.Health.Status}}' "$SRC"
df -h "$BASE"
docker exec "$SRC" sh -c 'du -sh /var/lib/mysql'
```

Lanjut hanya jika file Compose sesuai target, `health=healthy`, dan ruang kosong minimal tiga kali ukuran data.

## 2. Siapkan fungsi pembantu

Password root dibaca di dalam container, jadi tidak tampil di layar, riwayat shell, atau argumen proses host.

```bash
q() { docker exec -i "$1" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N "$1"' sh "$2"; }

# Satu baris per tabel: nama, jumlah baris, checksum isi.
fingerprint() {
  local table
  for table in $(echo "SELECT table_name FROM information_schema.tables WHERE table_schema='$2' AND table_type='BASE TABLE' ORDER BY table_name" | q "$1" "$2"); do
    printf '%s\t%s\t%s\n' "$table" \
      "$(echo "SELECT COUNT(*) FROM \`$table\`" | q "$1" "$2")" \
      "$(echo "CHECKSUM TABLE \`$table\`" | q "$1" "$2" | cut -f2)"
  done
}
```

## 3. Buat passphrase

Buat passphrase panjang di password manager owner, lalu jalankan baris pertama sendirian dan tempel passphrase saat diminta. Tanpa passphrase ini backup tidak bisa dibuka.

```bash
read -rsp 'Passphrase backup: ' PASS && printf '%s' "$PASS" > "$WORK/.pass" && unset PASS && echo
```

```bash
test -s "$WORK/.pass" && echo 'passphrase tersimpan sementara'
```

## 4. Backup

Sidik jari diambil sebelum dan sesudah dump. Tabel yang sama di keduanya tidak berubah selama backup, jadi isinya harus sama persis di hasil restore. Aplikasi tidak perlu dihentikan. Pilih jam sepi karena `CHECKSUM TABLE` membaca seluruh isi tabel.

```bash
BACKUP="$WORK/$DB.sql.gz.gpg"
START="$(date +%s)"
fingerprint "$SRC" "$DB" > "$WORK/sebelum.tsv"
docker exec "$SRC" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot --single-transaction --quick --routines --triggers --events --hex-blob --no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 "$1"' sh "$DB" \
  | gzip | gpg --batch --pinentry-mode loopback --passphrase-file "$WORK/.pass" --symmetric --cipher-algo AES256 --output "$BACKUP"
echo "status dump: ${PIPESTATUS[*]}"
fingerprint "$SRC" "$DB" > "$WORK/sesudah.tsv"
echo "durasi backup: $(( $(date +%s) - START )) detik"
```

Status harus `0 0 0`. Jangan menjalankan migrasi atau mengubah skema selama langkah ini.

```bash
open_backup() { gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$WORK/.pass" --decrypt "$BACKUP" | gunzip; }
( cd "$WORK" && sha256sum "$DB.sql.gz.gpg" | tee "$DB.sql.gz.gpg.sha256" )
open_backup | tail -n 1
open_backup | grep -cE '^(USE |CREATE DATABASE)'
```

Baris terakhir dump harus `-- Dump completed on ...`, dan hitungan `USE`/`CREATE DATABASE` harus `0` supaya restore tidak bisa mengarah ke database lain.

## 5. Restore ke container sekali pakai

Container memakai image MySQL yang sama dengan sumber, `--network none`, dan tanpa port. Ia tidak bisa menjangkau aplikasi, Xendit, Biteship, atau internet.

```bash
MYSQL_ROOT_PASSWORD="$(openssl rand -hex 24)"; export MYSQL_ROOT_PASSWORD
docker run -d --name "$CLONE" --network none \
  -e MYSQL_ROOT_PASSWORD -e MYSQL_DATABASE="$CLONE_DB" \
  "$(docker inspect --format '{{.Image}}' "$SRC")"
for _ in $(seq 60); do
  docker exec "$CLONE" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqladmin -uroot -h127.0.0.1 --silent ping' 2>/dev/null && break
  sleep 2
done
docker inspect --format 'network={{.HostConfig.NetworkMode}}' "$CLONE"
```

Hasil terakhir harus `network=none`. Pesan gpg `directory '.../.gnupg' created` pada pemakaian pertama wajar. Restore memakai file terenkripsi, bukan dump sementara, supaya yang diuji adalah file yang akan disimpan.

```bash
START="$(date +%s)"
( cd "$WORK" && sha256sum --check "$DB.sql.gz.gpg.sha256" )
open_backup | q "$CLONE" "$CLONE_DB"
echo "status restore: ${PIPESTATUS[*]}, durasi: $(( $(date +%s) - START )) detik"
```

## 6. Bandingkan

```bash
fingerprint "$CLONE" "$CLONE_DB" > "$WORK/clone.tsv"
comm -12 "$WORK/sebelum.tsv" "$WORK/sesudah.tsv" > "$WORK/stabil.tsv"
echo "tabel sumber: $(wc -l < "$WORK/sebelum.tsv"), clone: $(wc -l < "$WORK/clone.tsv"), stabil: $(wc -l < "$WORK/stabil.tsv")"
echo 'tabel stabil yang berbeda di clone (harus kosong):'
comm -23 "$WORK/stabil.tsv" "$WORK/clone.tsv"
echo 'tabel yang berubah selama backup (periksa manual):'
comm -13 "$WORK/stabil.tsv" "$WORK/sesudah.tsv" | cut -f1,2
```

**LULUS** jika jumlah tabel sumber dan clone sama, jumlahnya lebih dari nol, dan daftar tabel stabil yang berbeda kosong. Untuk tabel yang berubah selama backup, jumlah baris di `clone.tsv` harus berada di antara `sebelum.tsv` dan `sesudah.tsv`. Jika terlalu banyak yang berubah, ulangi pada jam yang lebih sepi.

## 7. Uji migrator rilis terhadap clone

Diperlukan sebelum deploy staging. Untuk backup production tanpa rilis, langkah ini boleh dilewati.

Ambil SHA `main` yang akan dideploy dan digest migrator dari ringkasan build **Build & Deploy** untuk SHA tersebut.

```bash
RELEASE_SHA=ISI_SHA_LENGKAP
MIGRATOR=ghcr.io/one2pret/onetone-store@sha256:ISI_DIGEST_MIGRATOR
docker pull "$MIGRATOR"
test "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$MIGRATOR")" = "$RELEASE_SHA" && echo 'image cocok dengan SHA'
echo 'SELECT COUNT(*), MIN(hash LIKE "baseline-manual%"), MAX(hash LIKE "baseline-manual%") FROM __drizzle_migrations' | q "$CLONE" "$CLONE_DB"
```

Jika kolom ketiga `1`, riwayat migrasi memakai baseline lama: pakai `MODE=--legacy-clone-baseline`, dan centang `legacy_baseline_confirm` saat deploy. Jika `0`, biarkan `MODE` kosong dan jangan centang opsi itu.

```bash
MODE=
DATABASE_URL="mysql://root:$MYSQL_ROOT_PASSWORD@127.0.0.1:3306/$CLONE_DB"; export DATABASE_URL
for _ in 1 2; do
  docker run --rm --network "container:$CLONE" -e APP_ENV=staging -e DATABASE_URL \
    "$MIGRATOR" node_modules/.bin/tsx scripts/migrate-mysql.ts $MODE
done
unset DATABASE_URL
```

Kedua run harus menampilkan `"status":"PASS"`, dan run kedua `applied: 0`. Dari `a42049a` (deploy staging terakhir, 2026-11-27) sampai `b6fe53f` tidak ada migrasi baru, jadi run pertama juga diharapkan `applied: 0`. Angka lain berarti kondisi staging berbeda dari catatan: berhenti dan ikuti [rekonsiliasi migrasi](../checkout/staging-migration-reconciliation-v11.md).

## 8. Simpan bukti

Bukti hanya berisi angka, waktu, dan checksum. Isi `hasil=` sendiri setelah menilai langkah 6 dan 7.

Untuk **staging**, workflow deploy memeriksa file `<SHA lengkap>.staging-rehearsal`. Bukti berlaku untuk satu SHA, jadi buat setelah semua PR yang akan ikut rilis sudah merged. Jika `main` berubah lagi, ulangi langkah 7 dan 8.

```bash
EVIDENCE="$BASE/release-evidence/$RELEASE_SHA.staging-rehearsal"
mkdir -p "$BASE/release-evidence"
{
  echo "release_sha=$RELEASE_SHA"
  echo "sumber=$SRC waktu_utc=$STAMP"
  echo "backup_sha256=$(cut -d' ' -f1 "$WORK/$DB.sql.gz.gpg.sha256")"
  echo "migrator=$MIGRATOR mode=${MODE:-kanonik}"
  echo "tabel=$(wc -l < "$WORK/clone.tsv") stabil=$(wc -l < "$WORK/stabil.tsv") berbeda=$(comm -23 "$WORK/stabil.tsv" "$WORK/clone.tsv" | wc -l)"
  echo 'hasil=ISI_LULUS_ATAU_GAGAL operator=ISI_INISIAL'
} > "$EVIDENCE"
```

Buka file itu dengan editor, isi baris terakhir, lalu hitung checksum. Nilai inilah yang dimasukkan ke input `staging_rehearsal_sha256`. Mengubah file setelahnya membuat deploy ditolak.

```bash
sha256sum "$EVIDENCE"
```

User SSH yang dipakai workflow harus bisa membaca file ini. Jika operator memakai user lain, atur kepemilikan file ke user deploy tanpa membukanya untuk semua orang.

Untuk **production**, letak dan format file (`.backup.enc`, `.rehearsal`, `.approved`) mengikuti [gate rilis production](../checkout/atomic-voucher-controlled-release.md#future-production-release). Panduan ini hanya menghasilkan backup dan buktinya.

## 9. Simpan salinan dan bersihkan

1. Salin `$BACKUP` dan file `.sha256` ke penyimpanan di luar server, lalu jalankan `sha256sum --check` di sana. Backup yang hanya ada di server yang sama hilang bersama servernya.
2. Hapus container latihan dan passphrase sementara. Perintah ini hanya menyentuh `onetone-rehearsal-db`.

```bash
docker rm -f -v "$CLONE"
rm -f "$WORK/.pass"
unset MYSQL_ROOT_PASSWORD
ls -l "$WORK"
```

Simpan backup sampai rilis berikutnya dinyatakan stabil. Lama retensi dan lokasi salinan ditentukan owner.

## Jika restore sungguhan diperlukan

Restore ke staging atau production **di luar panduan ini** dan butuh persetujuan RED tersendiri. Sebelum memintanya, siapkan: daftar transaksi yang masuk setelah waktu backup, status invoice di Xendit untuk transaksi itu, backup baru dari kondisi rusak, dan durasi restore dari langkah 5 sebagai perkiraan waktu henti. Untuk rilis tanpa migrasi, rollback cukup mengganti image aplikasi; database tidak perlu dipulihkan.

## Yang sudah dan belum diuji

| Bagian | Status |
| --- | --- |
| Perintah dump, enkripsi, restore, sidik jari, dan perbandingan pada MySQL 8.0.46 lokal dengan data contoh (46 tabel); satu baris yang sengaja diubah di clone terdeteksi | TESTED lokal |
| Migrator terhadap clone, riwayat kanonik dan baseline lama | TESTED lokal |
| Perintah Docker (`docker run`, `--network none`, `--network container:`) | Diuji di staging 2026-12-26 |
| Staging | LULUS 2026-12-26 |
| Production | Belum dijalankan |

## Riwayat latihan

Hanya angka, waktu, dan checksum. Dump, passphrase, dan isi tabel tidak pernah dicatat di repo.

### Staging, 2026-12-26

- **Host:** `vm-7-242-ubuntu`, sumber `onetone-db` (MySQL 8.0.46), Compose `/opt/onetone-store/docker-compose.yml`, data 209 MB. Operator: owner.
- **Backup** (langkah 4): mulai `20261226T072851Z`, status dump `0 0 0`, 21 detik, 46 tabel, sidik jari sebelum dan sesudah sama. SHA-256 file terenkripsi `17c537673a92246db1705d6e13c1f4d0f5e0cfdaf32f1e204a4652c0a1602b4f`.
- **Restore** (langkah 5–6): clone `network=none`, checksum file cocok, status restore `0 0`, 4 detik. Tabel sumber 46, clone 46, stabil 46, berbeda 0.
- **Migrator** (langkah 7): image `sha256:1923ce26e62d983f5b60c9c54e1fe48163f9c6af3478bb62a4c11ba12c619c95`, label revisi `b6fe53f`. Riwayat migrasi staging memakai baseline lama (`__drizzle_migrations` 6 baris, kolom ketiga `1`), jadi `MODE=--legacy-clone-baseline`. Dua run: `{ previous: 21, applied: 0 }`, `mysql_runtime_schema` PASS tanpa kolom, index, foreign key, atau check yang hilang.
- **Bukti** (langkah 8): `release-evidence/b6fe53f927aa8e37b1eea70246857bedf1b750e0.staging-rehearsal`, `hasil=LULUS`, SHA-256 `6f6de7d5f2563a1f5f334fb1179e4fed74ce4a8e40b0539b193728ff34ac6892`. Berlaku hanya untuk `main=b6fe53f`; deploy staging dengan baseline ini perlu `legacy_baseline_confirm` dicentang.
- **Salinan dan pembersihan** (langkah 9): backup dan `.sha256` disalin ke perangkat owner, `sha256sum --check` OK. Container latihan dan passphrase sementara dihapus. Tidak ada container staging yang di-restart, dan tidak ada deploy.
