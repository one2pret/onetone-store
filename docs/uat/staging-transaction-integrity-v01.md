# UAT staging: integritas transaksi v0.1

- **Cakupan:** PR #107, #109, #110, #111, #114 (sudah di `main`) dan #112 (API mobile, setelah merged)
- **Status:** panduan. Semua skenario di bawah **belum dijalankan di staging** (`UNVERIFIED`).
- **Lingkungan:** staging saja, dengan Xendit Test Mode dan Biteship Testing. Jangan jalankan di production.

Checkout website biasa (`ORD...`) dan checkout sandbox (`SBX-...`) memakai alur berbeda. Panduan ini menguji alur `ORD`. Untuk `SBX`, lanjutkan memakai [UAT webhook sandbox](sandbox-xendit-webhook-20261106.md), [sinkronisasi ledger](xendit-test-webhook-ledger-sync-v01.md), dan [UAT booking Biteship](biteship-sandbox-booking-v02.md).

## 1. Sebelum deploy

Deploy staging dan perubahan variabel GitHub butuh konfirmasi owner.

1. Selesaikan merge semua PR yang ikut rilis, lalu tunggu build `main` hijau.
2. Jalankan [latihan backup dan restore](../runbooks/backup-restore-rehearsal-v01.md) untuk SHA `main` tersebut. Hasilnya adalah file bukti dan checksum yang diminta workflow.
3. Catat digest image aplikasi yang sedang berjalan untuk rollback: `docker inspect --format '{{.Config.Image}}' onetone-app`.
4. Biarkan `BITESHIP_SANDBOX_BOOKING_ENABLED_TEST` bernilai `false`.
5. Periksa voucher aktif di staging. Nilai "Maksimal per user" sekarang berlaku untuk semua voucher umum, bawaannya 1 kali.
6. Pastikan rahasia yang dibutuhkan terisi, tanpa menampilkan nilainya, dan kunci berada di mode test. Cek ini diulang setelah deploy:

```bash
docker exec onetone-app sh -c '
for name in AUTH_SECRET CRON_SECRET XENDIT_WEBHOOK_TOKEN; do
  eval "value=\${$name:-}"; [ -n "$value" ] && echo "$name=TERISI" || echo "$name=KOSONG"
done
case "${XENDIT_SECRET_KEY:-}" in xnd_development_?*) echo XENDIT=TEST;; *) echo XENDIT=BUKAN_TEST;; esac
case "${BITSHIP_API_KEY:-}" in biteship_test.?*) echo BITESHIP=TEST;; *) echo BITESHIP=BUKAN_TEST;; esac'
```

`KOSONG` atau `BUKAN_TEST` berarti berhenti. Cron dan API mobile menolak semua permintaan jika rahasianya kosong.

## 2. Deploy staging

Di GitHub: **Actions**, **Build & Deploy**, **Run workflow**, branch `main`, lalu isi:

| Input | Nilai |
| --- | --- |
| `staging_only_confirm` | dicentang |
| `staging_rehearsal_sha256` | checksum file bukti dari latihan backup |
| `legacy_baseline_confirm` | dicentang hanya jika latihan menunjukkan baseline lama |
| `production_build_only` | tidak dicentang |

Migrator tidak diharapkan mengubah apa pun (`applied: 0`). Setelah selesai, cocokkan SHA pada image yang berjalan:

```bash
docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$(docker inspect --format '{{.Image}}' onetone-app)"
```

Buka beranda, detail produk, dan login. Jika gagal, langsung ke bagian Rollback.

## 3. Data uji

- Dua akun pelanggan khusus uji (A dan B), satu akun kasir, satu akun admin. Jangan memakai data pelanggan asli.
- Satu produk dengan berat dan stok Gudang Online 5, satu produk dengan varian, satu produk bertanda hanya toko.
- Voucher `UJI-SATU`: umum, kuota 10, maksimal 1 per user. Voucher `UJI-KUOTA`: umum, kuota 1.
- Akun A menjadi member dengan saldo poin. Satu afiliasi aktif dengan rekening uji dan komisi disetujui yang mencapai batas minimal payout.
- Di dashboard Xendit pastikan **Test Mode** aktif dan callback Invoice mengarah ke `/api/webhooks/xendit` staging, termasuk callback invoice kedaluwarsa. Jangan mengubah callback Live Mode.

## 4. Pemeriksaan data per order

Blok ini hanya membaca, dan dipakai setelah setiap skenario pembayaran. Ganti nomor order di baris pertama.

```bash
ORDER=ORD_ISI_NOMOR
printf '%s' "$ORDER" | grep -Eq '^[A-Z0-9-]+$' && docker exec -i onetone-db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -t onetone_db' <<SQL
START TRANSACTION READ ONLY;
SELECT id, status, total, discount_amount, points_redeemed, points_earned, voucher_id INTO @id, @st, @tot, @disc, @pr, @pe, @v FROM orders WHERE order_number = '$ORDER';
SELECT @st AS status, @tot AS total, @disc AS diskon, @pr AS poin_dipakai, @pe AS poin_didapat;
SELECT invoice_status, amount, paid_at FROM invoices WHERE order_id = @id ORDER BY id;
SELECT type, COUNT(*) AS jumlah, SUM(quantity_delta) AS stok FROM inventory_movements WHERE reference_type = 'order' AND reference_id = @id GROUP BY type;
SELECT delta, reason FROM points_ledger WHERE order_id = @id ORDER BY id;
SELECT code, quota, used_count FROM vouchers WHERE id = @v;
SELECT from_status, to_status, changed_by, note FROM order_status_logs WHERE order_id = @id ORDER BY id;
COMMIT;
SQL
```

## 5. Skenario

Isi kolom hasil dengan `PASS`, `FAIL`, atau `SKIP` beserta waktu. Simpan nomor order dan tangkapan layar di penyimpanan privat, bukan di repo ini.

### A. Checkout dan pembayaran

| ID | Langkah | Hasil yang diharapkan | Hasil |
| --- | --- | --- | --- |
| A1 | Checkout 1 produk, bayar lewat simulasi Test Mode | Order `packing`, satu invoice `paid`, stok berkurang 1, satu log menuju `packing` | |
| A2 | Kirim ulang callback PAID untuk A1 dari dashboard Xendit | Respons `200` dengan `result: duplicate`; stok, poin, voucher, dan log tidak bertambah | |
| A3 | Checkout, lalu kedaluwarsakan invoice di Test Mode | Order `expired`; stok, poin, dan voucher kembali tepat sekali | |
| A4 | Kirim ulang callback EXPIRED untuk A3 | `200`, tidak ada pengembalian kedua | |
| A5 | Pada order A3, tekan **Bayar Ulang**, lalu bayar | Invoice baru, stok terpotong lagi sekali, order `packing` | |
| A6 | Checkout, lalu **Batalkan Pesanan** sebelum bayar | Order `cancelled`, stok kembali, invoice di Xendit menjadi kedaluwarsa | |
| A7 | Bayar invoice, lalu segera coba batalkan sebelum halaman diperbarui | Pembatalan ditolak dan order berakhir `packing`; uang tidak hilang dari catatan | |
| A8 | Klik tombol bayar dua kali dengan cepat | Tepat satu order dan stok terpotong sekali | |
| A9 | Kirim callback dengan token salah ke staging (perintah di bawah) | `401`, tidak ada perubahan | |
| A10 | Ubah harga ongkir di form lewat alat developer browser | Total memakai tarif dari server, atau checkout ditolak | |
| A11 | Checkout dengan alamat tanpa titik koordinat | Ditolak dengan pesan jelas, tidak ada order baru | |
| A12 | Opsional, butuh konfirmasi karena mengubah kunci staging: checkout saat Xendit TEST tidak bisa membuat invoice | Checkout gagal, order `cancelled`, stok, voucher, poin, dan keranjang kembali | |

Untuk A9, isi `STAGING_URL` dengan alamat staging lebih dulu:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$STAGING_URL/api/webhooks/xendit" -H 'x-callback-token: salah' -H 'Content-Type: application/json' -d '{}'
```

Jika dashboard Xendit tidak menyediakan kirim ulang callback, tandai A2 dan A4 `SKIP`. Jangan menyalin token callback ke terminal atau chat untuk membuat callback buatan.

### B. Voucher dan poin

| ID | Langkah | Hasil yang diharapkan | Hasil |
| --- | --- | --- | --- |
| B1 | Akun A memakai `UJI-SATU`, order belum dibayar, lalu memakainya lagi | Order kedua ditolak: batas pemakaian akun tercapai | |
| B2 | Batalkan order B1, lalu pakai `UJI-SATU` lagi | Diterima | |
| B3 | Akun A dan B checkout dengan `UJI-KUOTA` hampir bersamaan | Tepat satu diterima, yang lain: kuota habis | |
| B4 | Bayar order pemenang B3 | `used_count` naik tepat 1 | |
| B5 | Checkout dengan poin melebihi saldo, lalu melebihi total belanja | Keduanya ditolak dengan pesan jelas; saldo tidak berubah | |
| B6 | Checkout dengan sebagian poin, lalu batalkan | Poin kembali tepat sekali di `points_ledger` | |

### C. Admin, kurir, dan cron

| ID | Langkah | Hasil yang diharapkan | Hasil |
| --- | --- | --- | --- |
| C1 | Admin mengubah status order lewat dashboard | Berhasil, log mencatat admin tersebut | |
| C2 | Login sebagai kasir lalu pelanggan, buka halaman order admin | Akses ditolak | |
| C3 | Order berstatus `waiting_payment` di dashboard admin | Pilihan status tidak bisa mengembalikan order ke `waiting_payment` | |
| C4 | Kirim ulang satu webhook dari Biteship Testing untuk pengiriman yang ada | Status mengikuti data Biteship; kirim ulang tidak menggandakan stok atau riwayat | |
| C5 | Panggil `/api/cron/check-expired-orders` tanpa header | `401` | |
| C6 | Biarkan jadwal cron staging berjalan (pastikan jadwalnya memang terpasang) saat ada order lewat batas bayar | Jawaban memuat `expired`, `paid`, dan `failed`; `failed` harus 0 | |

### D. Payout afiliasi

Tidak ada uang yang dikirim otomatis. Jangan mentransfer apa pun selama uji.

| ID | Langkah | Hasil yang diharapkan | Hasil |
| --- | --- | --- | --- |
| D1 | Ajukan payout dari dua tab bersamaan | Tepat satu permintaan tercatat | |
| D2 | Admin menyetujui, lalu mencoba menolak dari tab lama | Penolakan ditolak: payout sudah diproses | |
| D3 | Ajukan payout lain, lalu admin menolaknya | Komisi kembali tersedia untuk diajukan | |

### E. API mobile (hanya setelah #112 merged dan ikut dideploy)

| ID | Langkah | Hasil yang diharapkan | Hasil |
| --- | --- | --- | --- |
| E1 | Buka katalog, muat halaman berikutnya | Tidak ada produk ganda; produk hanya toko tidak muncul | |
| E2 | Tambah produk bervarian tanpa memilih varian | Ditolak dengan `variant_required` | |
| E3 | Tambah dua varian berbeda | Dua baris keranjang dengan stok varian masing-masing | |
| E4 | Isi jumlah melebihi stok | Ditolak dengan `insufficient_stock` | |
| E5 | Hapus akun uji | Alamat dan keranjang terhapus, riwayat order tetap | |

## 6. Log yang diperiksa

```bash
docker logs --since 2h onetone-app 2>&1 | grep -E 'legacy_settlement|Legacy checkout|Repay:|Bitship webhook error|Cron expired'
```

`mismatch`, `conflict`, `invoice_not_recorded`, atau `retry` yang berulang perlu ditelusuri sebelum melanjutkan. Periksa log sebelum membagikannya, karena detail error bisa memuat data order.

## 7. Berhenti dan rollback

Hentikan uji jika ada stok, poin, voucher, atau uang yang berubah dua kali, order tanpa invoice yang tetap bisa dibayar, atau callback yang terus menjawab `503`.

1. Catat nomor order dan waktunya, lalu simpan log.
2. Selesaikan atau kedaluwarsakan invoice TEST yang masih terbuka.
3. Dengan persetujuan owner, kembalikan `ONETONE_APP_IMAGE` di `.env` staging ke digest yang dicatat di langkah 1.3, lalu jalankan `docker compose up -d --no-deps onetone-app` di `/opt/onetone-store`.
4. Database tidak perlu dipulihkan karena rilis ini tidak membawa migrasi. Jika datanya sendiri rusak, ikuti bagian restore di panduan latihan backup.

## 8. Selesai

UAT lulus jika semua skenario A sampai D `PASS`, atau `SKIP` dengan alasan yang diterima owner. Bagian E menyusul rilis #112. Catat SHA, tanggal, dan ringkasan di `docs/knowledge/` sebagai `UAT_PASS` atau `STAGING_VERIFIED`, tanpa nomor order atau data pelanggan. Hasil staging tidak berarti production siap; production tetap mengikuti [gate rilisnya](../checkout/atomic-voucher-controlled-release.md).
