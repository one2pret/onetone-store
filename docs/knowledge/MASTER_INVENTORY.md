# ONETONE — Project Master Inventory

- **ID:** `INV-001`
- **Snapshot:** 2026-12-19 (UTC), dibuat oleh agent dari GitHub API dan source code. Angka branch/commit adalah snapshot, bukan fakta permanen.
- **Pembaruan 2026-12-24:** PR #107, #108, dan #110 merged; `main=325107f`. Draft terbuka: #109, #111–#114. Repo knowledge lama ("OneTone AI Knowledge Starter") dicari pada 200 repo yang paling baru di-push dan tidak ditemukan; daftar masih berlanjut, jadi belum bisa dipastikan tidak ada. Audit webhook kurir selesai (`SEC-WH-002`). Rincian: [`REL-003`](checkpoints/2026-12-24-transaction-integrity.md).
- **Jenis bukti:** `GITHUB VERIFIED` kecuali disebut lain. Status runtime VPS **tidak** dibaca langsung oleh agent (tidak ada akses VPS).
- **Privasi:** repo ini public. Tidak ada IP, hostname privat, credential, data pelanggan atau isi env di dokumen ini.

## 1. Repository

| Repository | Visibility | Default | HEAD `main` (snapshot) | Peran |
| --- | --- | --- | --- | --- |
| `one2pret/onetone-store` | public | `main` | `acba7ae` (merge PR #106, 2026-12-09) | Web Next.js (customer, admin, POS), REST API untuk mobile, webhook Xendit/Biteship, migrasi MySQL, workflow CI/CD dan audit, knowledge teknis (`docs/knowledge/`). |
| `one2pret/onetone-mobile` | private | `main` | `471e400` (merge PR #45, 2026-11-21) | Flutter Android customer app. Knowledge sendiri di `AGENTS.md` dan `docs/ai/`. |
| `one2pret/onetone-knowledge` | — | — | **tidak ada** | Masih usulan (lihat [README](README.md)). Tidak ditemukan pada daftar repo akun `one2pret` per 2026-12-19. Tidak dibuat oleh agent. |
| `one2pret/onetone`, `one-tone-system-market`, `one-tone-proto` | private/private/public | — | push terakhir Jun/Apr 2026 | Repo lama/prototipe. Tidak dipakai oleh pipeline saat ini; isi belum diaudit. |
| `one2pret/onevps-sumopod` | private | — | push terakhir 2026-09-30 | Kemungkinan catatan infrastruktur VPS. Belum diaudit; isi private tidak boleh disalin ke repo ini. |

## 2. Branch `onetone-store`

- `main` dan `production` **diverged**: `main` 248 commit ahead, 3 behind (`production`), dibanding 240/3 pada checkpoint 2026-12-08. Selisih sisi `production` hanya PR #102 (`.github/workflows/deploy.yml`) dan merge lama PR #52.
- `production` HEAD: `372c671` (merge PR #102, 2026-12-03).
- **Branch protection:** API branch melaporkan `protected=false` untuk `main` dan `production`. Belum diketahui apakah ada ruleset repository yang tidak tampil di field ini.
- 59 branch total. 56 branch feature/fix/docs/release sudah tercakup penuh di `main` (ahead 0). Pengecualian:
  - `feature/mobile-api-readiness` tampil 3 commit ahead, tetapi isinya sudah masuk `main` lewat squash merge PR #53 (`app/api/cart`, `app/api/products`, `docs/MOBILE-API-READINESS.md`). Aman sebagai kandidat hapus.
  - `safety/disable-legacy-production-auto-deploy-v01` sudah merged ke `production` lewat PR #102.
- Tidak ada PR terbuka. Tidak ada PR yang ditutup tanpa merge dalam 100 PR terakhir. Nomor PR terakhir: #106.

## 3. PR prioritas (diverifikasi ulang 2026-12-19)

| PR | Base | Merged UTC | Merge commit | Status |
| --- | --- | --- | --- | --- |
| [#102](https://github.com/one2pret/onetone-store/pull/102) | `production` | 2026-12-03 02:41 | `372c671` | MERGED_NOT_DEPLOYED (hanya workflow; tidak mengganti image app) |
| [#103](https://github.com/one2pret/onetone-store/pull/103) | `main` | 2026-12-04 14:59 | `f2ca1b6` | MERGED; auditor terpasang di host menurut run 2026-12-09 |
| [#104](https://github.com/one2pret/onetone-store/pull/104) | `main` | 2026-12-04 15:08 | `fb338ff` | MERGED; [run 48272763778](https://github.com/one2pret/onetone-store/actions/runs/48272763778) sukses, hasil audit `UNVERIFIED` |
| [#105](https://github.com/one2pret/onetone-store/pull/105) | `main` | 2026-12-09 01:32 | `1886f61` | MERGED (dokumentasi checkpoint `REL-001`) |
| [#106](https://github.com/one2pret/onetone-store/pull/106) | `main` | 2026-12-09 09:51 | `acba7ae` | MERGED (dokumentasi audit host pertama) |

## 4. GitHub Actions `onetone-store`

| Workflow | Trigger | Fungsi | Run terakhir |
| --- | --- | --- | --- |
| `deploy.yml` Build & Deploy | push `main`, push `release/atomic-voucher-*`, manual | Push hanya build dan publish image GHCR. Deploy staging hanya lewat dispatch manual dengan konfirmasi dan bukti rehearsal. Production build hanya artifact. | `success` 2026-12-09 (push `main`) |
| `pr-checks.yml` | PR ke `main`/`production` | `tsc --noEmit`, unit test, integration test MySQL | `success` 2026-12-09 |
| `production-audit-static.yml` | PR | Uji statis auditor | `success` 2026-12-04 |
| `production-readiness-audit.yml` | manual, Environment `production-audit` | Audit host read-only lewat SSH forced command | `success` 2026-12-09 |
| `release-production.yml` | manual di `production` | Rilis production dengan digest, backup dan rehearsal hash | Belum pernah dijalankan (file hanya ada di `main`, belum di `production`) |

Catatan CI: `package-lock.json` tidak sinkron dengan `package.json`, sehingga CI memakai `npm install` bukan `npm ci`. Repo juga menyimpan `pnpm-lock.yaml` dan file `pnpm-workspace copy.yaml`. Dua lockfile berisiko build tidak reproducible.

## 5. Aplikasi dan modul `onetone-store` (source `main`)

- **Stack:** Next.js 16 App Router, React 19, TypeScript strict, Tailwind 4 + shadcn/ui, Drizzle ORM + MySQL 8, NextAuth v5 JWT, Zod, Cloudflare R2, sharp, Xendit, Biteship, Vitest. ±39 ribu baris TS/TSX di `app/` dan `lib/`.
- **Route group:** `(marketplace)`, `(shop)`, `(checkout)`, `(auth)`, `(admin)`, `(pos)`.
- **Migrasi:** `lib/db/migrations` `0000`–`0020`; runner `scripts/migrate-mysql.ts` dengan journal/checkpoint.
- **Test:** 94 file unit/component/action/API, 801 test **PASS** lokal pada `acba7ae` (2026-12-19, tanpa MySQL). 9 file integration MySQL dijalankan di CI.

### Jalur checkout yang hidup berdampingan

| Jalur | Dipakai oleh | Ongkir server-trusted | Atomic | Idempotency | Status |
| --- | --- | --- | --- | --- | --- |
| Server Action `app/actions/orders.ts:createOrder` | Website customer (`CheckoutForm.tsx`) | **Tidak** (dibaca dari form) | Sebagian (order + voucher + poin saja) | Tidak | Jalur legacy, juga ada di source `production` |
| `POST /api/orders` | Tidak dipakai Flutter (Flutter hanya `GET /api/orders`) | **Tidak** (dibaca dari body) | Tidak | Tidak | Jalur legacy, juga ada di source `production` |
| `POST /api/checkout/sandbox-order` | Flutter testing APK | Ya (`loadTrustedCheckoutSelection`) | Ya | `Idempotency-Key` | Staging/TEST saja, gate flag |
| `POST /api/checkout/production-preflight` | UAT staging | Ya | Read-only | — | Staging saja, triple gate |

### Webhook

- `app/api/webhooks/xendit`: token callback diverifikasi. Invoice `SBX-` dialihkan ke prosesor sandbox transaksional. Jalur legacy memeriksa status lalu menulis beberapa tabel terpisah (invoice, order, log, voucher, komisi, poin, stok). Tidak ada penjagaan PAID-setelah-EXPIRED atau EXPIRED-setelah-PAID, dan efek poin/voucher dibungkus `try/catch` yang menelan error.
- `app/api/webhooks/bitship`: ada, belum diaudit detail pada snapshot ini.

## 6. Kontrak API Mobile ↔ Store

Endpoint yang dipanggil Flutter (`lib/**`) dan keberadaannya di `app/api` pada `main`:

| Endpoint | Ada di Store | Catatan |
| --- | --- | --- |
| `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/register` | Ya | |
| `GET /api/products`, `GET /api/products/{id}`, `GET /api/categories`, `GET /api/banners` | Ya | |
| `GET/POST /api/cart`, `PUT/DELETE /api/cart/{id}` | Ya | |
| `GET/POST /api/addresses`, `PUT/DELETE /api/addresses/{id}` | Ya | Store juga punya `/api/addresses/{id}/default` yang tidak dipakai Flutter |
| `POST /api/shipping/rates` | Ya | Memakai `loadFreshCheckoutRates` (server-trusted) |
| `POST /api/checkout/sandbox-order` | Ya | Gate staging |
| `GET /api/orders`, `GET /api/orders/{id}` | Ya | Riwayat SBX dan ringkasan `sandboxBooking` |

Tidak ditemukan endpoint yang dipanggil Flutter tetapi hilang di Store. Bentuk response per field belum dibandingkan otomatis; `docs/ai/API_CONTRACTS.md` di repo mobile tetap acuan kontrak.

## 7. `onetone-mobile`

- Flutter, `dio`, `flutter_secure_storage`, `geolocator`, `url_launcher`; versi `0.1.2+3`. 12 file test.
- Workflow: `flutter-check.yml`, `android-testing-signed.yml`, `android-production-release.yml`, `android-play-internal-candidate.yml`. Run terakhir `main` sukses 2026-11-20.
- PR terbuka lama (kemungkinan superseded): #2, #5 (draft), #10, #26. Status mobile terakhir di `docs/ai/STATUS.md` bertanggal 2026-11-16.

## 8. Infrastruktur (ringkasan non-sensitif)

Sumber: checkpoint `REL-001`, `docker-compose*.yml`, workflow. Detail host disimpan di kanal privat.

- VPS Ubuntu dengan Docker Compose. Production memakai container `onetone-app` (image `ghcr.io/one2pret/onetone-store:production`) dan `onetone-db` (MySQL 8.0, ada healthcheck). Container app **tidak** punya healthcheck.
- Staging di host yang sama dengan path Compose terpisah; dideploy hanya lewat dispatch manual.
- Layanan lain di VPS (dilaporkan operator): Odoo 19, monitoring. Reverse proxy/tunnel (Nginx Proxy Manager, Cloudflare Tunnel), Portainer dan Beszel disebut dalam brief owner tetapi **belum diverifikasi** dari repo ini.
- Backup/restore production: **UNVERIFIED**.

## 9. Gap knowledge terhadap brief owner (2026-12-19)

Brief owner meminta file berikut. Kondisi aktual:

| File diminta | Kondisi | Pengganti yang ada |
| --- | --- | --- |
| `README.md`, `AGENTS.md`, `CLAUDE.md` | Ada di root | `CLAUDE.md` bagian sprint masih Juli 2026 dan memuat akun demo. Perlu dirapikan. |
| `CURRENT_STATE.md` | Tidak ada | `docs/knowledge/CURRENT_STATUS.md` |
| `DECISIONS.md` | Ada | `docs/knowledge/DECISIONS.md` |
| `ROADMAP.md`, `NEXT_STEPS.md` | Tidak ada sebelum audit ini | `docs/knowledge/ROADMAP.md` (baru, memuat register P0–P4 dan next action) |
| `ARCHITECTURE.md` | Tidak ada | Sebagian di `CLAUDE.md`, `DESIGN.md`, `graphify-out/` dan inventory ini |
| `RUNBOOK.md` | Tidak ada satu file | `docs/runbooks/*`, `docs/DEPLOY-VPS-UBUNTU.md` |
| `CHANGELOG.md` | Tidak ada | Riwayat PR GitHub |
| `SECURITY.md` | Tidak ada | Aturan di `AGENTS.md` |
| `UAT_REGISTER.md` | Tidak ada | `docs/uat/*` (per milestone) |
| `AGENT_HANDOFF.md` | Tidak ada | Bagian handoff di checkpoint `REL-001` dan `REL-002` |

Keputusan: tidak membuat semua file kosong. File baru hanya `MASTER_INVENTORY.md` dan `ROADMAP.md`; sisanya ditautkan ke dokumen yang sudah ada.
