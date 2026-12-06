# Bizmo.Atlas — üretim (10.0.0.30)

Bizmo Cloud sunucusunda (10.0.0.30) Docker yığını. Diğer Bizmo uygulamaları gibi dış trafik Bizmo Cloud nginx'inden
(`bizmo-cloud-app`, `bizmo-cloud-network`) gelir; konteyner portları yalnız `127.0.0.1`'e açıktır.

| | Değer |
|---|---|
| Yönetim paneli + API | `https://atlas.bizmo.work` (`/` → web, `/api/` `/scim/` `/health` → API) |
| Personel portalı | `https://atlas-portal.bizmo.work` |
| Erişim | Yalnız iç ağ (nginx 8443). İnternete (8444) açık değil. |
| Port bloğu | 8780–8789: web 8780, API 8781, portal 8782, PostgreSQL 8785 |
| Konteynerler | `bizmo_atlas_{postgres,api,web,portal}` (compose projesi `bizmo-atlas`) |
| Ağ adları (bizmo-cloud-network) | `bizmo-atlas-api`, `bizmo-atlas-web`, `bizmo-atlas-portal` |
| Veri | PostgreSQL 17, birim `bizmo_atlas_pg17_data` (sunucu dosya yazmaz; raporlar istekte üretilir). Gece şifreli yedek: aşağıda "Yedek" |
| Sırlar | `~/bizmo-atlas-secrets/.env.prod` (600) — örnek: `env.prod.example` |
| İmaj | `bizmo-atlas:prod`, her derlemede ayrıca `bizmo-atlas:<git sha>` (geri dönüş) |
| Kimlik | `AUTH_MODE=hybrid`, `BIZMO_ID_ISSUER=https://id.bizmo.work/realms/bizmo`, `BIZMO_ID_CLIENT_ID=bizmo-atlas` |
| Çerçeve | Derlemede `OS_ORIGINS=https://os.bizmo.works,https://os.bizmo.work` → `frame-ancestors 'self' https://os.bizmo.works https://os.bizmo.work` |

## İlk kurulum

1. **Sırlar** (değerler yazdırılmaz; tekrar çalıştırmak güvenlidir):
   ```bash
   infra/prod/init-secrets.sh <ilk-yönetici-e-postası>
   ```
2. **Yayın** (derleme, yığın, göçler, ilk yönetici, duman testi):
   ```bash
   infra/prod/deploy.sh
   ```
   İlk yönetici (`SUPER_ADMIN`, kurum slug'ı `default`) yalnız veritabanında hiç kullanıcı yokken
   `bootstrap-admin.mjs` ile açılır; parolası `ATLAS_ADMIN_PASSWORD`. **Örnek veri (`prisma/seed.ts`) üretimde
   çalıştırılmaz**: parolaları depoda açıktır ve sentetik personel/değerlendirme içerir.
3. **nginx**: `nginx-atlas.conf` bloğu `bizmo-cloud-hub/docker/nginx/frontend-ssl.conf`'a eklenir (dosya başındaki
   açıklama: 8008 yönlendirme ve 8444 ofis içi geri dönüş listelerine iki ad). Sonra:
   ```bash
   docker exec bizmo-cloud-app nginx -t && docker exec bizmo-cloud-app nginx -s reload
   ```
4. **Sertifika**: `bizmo-work` sertifikası wildcard değildir; iki ad eklenir (`--expand`, liste **eksiksiz** olmalı;
   önce `certificates --cert-name bizmo-work` ile bugünkü listeyi doğrulayın):
   ```bash
   docker run --rm -v docker_certbot-certs:/etc/letsencrypt -v ~/letsencrypt/work:/var/lib/letsencrypt \
     -v ~/letsencrypt/logs:/var/log/letsencrypt -v ~/.secrets/cloudflare.ini:/cf.ini:ro certbot/dns-cloudflare certonly \
     --dns-cloudflare --dns-cloudflare-credentials /cf.ini --cert-name bizmo-work --expand --non-interactive \
     -d cloud.bizmo.work -d helpdesk.bizmo.work -d id.bizmo.work -d loop.bizmo.work -d os.bizmo.work -d os.bizmo.works \
     -d report.bizmo.work -d sites.bizmo.work -d time.bizmo.work -d todo.bizmo.work \
     -d atlas.bizmo.work -d atlas-portal.bizmo.work
   docker exec bizmo-cloud-app nginx -s reload
   ```
   `~/letsencrypt/renew.sh` sonraki yenilemelerde listeyi korur.
5. **İç DNS** (10.0.0.1): `atlas.bizmo.work` ve `atlas-portal.bizmo.work` → A `10.0.0.30`. Kayıt gelene kadar
   `smoke.sh` `curl --resolve` ile doğrular.

## Güncelleme ve geri dönüş

```bash
git pull && infra/prod/deploy.sh                          # yeni sürüm (göçler API açılışında)
infra/prod/deploy.sh --no-build                           # yalnız sır/ayar değişikliği
ATLAS_IMAGE_TAG=<eski-sha> infra/prod/deploy.sh --no-build # önceki imaja dönüş (göçler geri alınmaz)
infra/prod/smoke.sh                                       # duman testi
```

`NEXT_PUBLIC_*` ve `OS_ORIGINS` derlemede gömülür (`compose.yml` → `build.args`); adres değişirse yeniden derleyin.

## Bizmo.ID

Üretimde `bizmo-atlas` istemcisi Bizmo.ID paneline kaydedilene kadar giriş ekranı **"Bizmo.ID bağlı değil"** der,
yerel e-posta/şifre girişi açık kalır. Kayıt (`docs/BIZMO_ID.md` "Bizmo.ID paneline kayıt", erişim kapalı: `access`
rolü kimseye verilmez) yapılınca panelde **Sırları göster** ile alınan değerler doğrudan `.env.prod`'a yazılır:
`BIZMO_ID_CLIENT_SECRET`, `BIZMO_ID_WEBHOOK_SECRET` (ve SCIM açılacaksa `BIZMO_ID_SCIM_TOKEN`), ardından
`infra/prod/deploy.sh --no-build`.

| Alan | Değer |
|---|---|
| Uygulama adresi | `https://atlas.bizmo.work` |
| Callback | `https://atlas.bizmo.work/api/auth/bizmo-id/callback` |
| Back-channel logout | `https://atlas.bizmo.work/api/auth/bizmo-id/backchannel-logout` |
| Webhook | `https://atlas.bizmo.work/api/auth/bizmo-id/webhook` (iç DNS kaydından sonra) |
| SCIM | `https://atlas.bizmo.work/scim/v2` |

Webhook, back-channel logout ve SCIM nginx'te yalnız iç ağdan (10/8, 172.16/12, 192.168/16) açıktır.

## Bizmo.OS

Katalogda `atlas` hazır (erişim rolü `bizmo-atlas:access`). Çatı `os.bizmo.works` Atlas'tan farklı site olduğu için
çerçevede Atlas oturumu tutmaz (`docs/BIZMO_OS.md`); çatı `os.bizmo.work`'e taşınana kadar Bizmo.OS'ta
`APP_TIER_ATLAS=link` önerilir (Bizmo.OS tarafında, ayrı karar).

## Yedek

Kalıcı veri yalnız PostgreSQL birimi `bizmo_atlas_pg17_data`'dadır. Gece yedeği ve aylık geri yükleme tatbikatı
(Bizmo.HelpDesk/Bizmo.Loop düzeni) kullanıcı crontab'ında:

```cron
55 2 * * * /home/cloudadmin/bizmo-projects/Bizmo.HRPDR/infra/prod/backup.sh 2>>/home/cloudadmin/bizmo-atlas-data/backups/logs/cron.log
0 5 3 * * /home/cloudadmin/bizmo-projects/Bizmo.HRPDR/infra/prod/restore-drill.sh >>/home/cloudadmin/bizmo-atlas-data/backups/logs/drill.log 2>&1
```

| | |
|---|---|
| Arşiv | `~/bizmo-atlas-data/backups/atlas-<zaman>.tar.gz.enc` (+ `.sha256`): `atlas.dump` (pg_dump -Fc), `globals.sql`, `MANIFEST` (sürüm, son göç, tüm tabloların satır sayısı), `SHA256SUMS` |
| Şifre | AES-256-CBC, anahtar `~/bizmo-atlas-secrets/backup.env` → `BACKUP_ENCRYPTION_KEY` (ilk çalıştırmada üretilir). **Çevrim dışı saklayın**; o olmadan yedek açılmaz |
| Saklama | 14 gün her gün, 8 hafta pazar, 12 ay her ayın 1'i (`KEEP_DAILY`, `KEEP_WEEKS`, `KEEP_MONTHS`) |
| Dış kopya | Ortak `minio` konteynerinde kova `bizmo-atlas-backups/db/` (sürümleme açık, nesneler 400 gün). MinIO verisi ayrı diskte (`/media/cloudadmin/Cloud`, aynı sunucu). Yazan kullanıcı `bizmo-atlas-backup` yalnız bu kovaya yazar/okur/listeler, **silemez**. Kurulum bir kez: `infra/prod/minio-setup.sh` (yönetici bilgisi konteyner içinde okunur; `backup.env`'e `BACKUP_OFFSITE_*` yazar) |
| Tatbikat | `restore-drill.sh [arşiv]`: ağsız geçici PostgreSQL 17'de (canlıyla aynı imaj) çözer, sağlamaları doğrular, yükler; son göçü ve her tablonun satırlarını MANIFEST ile karşılaştırır. Canlıya dokunmaz |
| İzleme | `~/bizmo-atlas-data/status/atlas_backup.prom`, `atlas_restore_drill.prom`; günlükler `backups/logs/` |

Elle yedek: `infra/prod/backup.sh` (terminalde çıktıyı ekrana yazar). Geri yükleme (canlıya, **veri silinir**):
```bash
mkdir -p /tmp/atlas-geri && openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENCRYPTION_KEY \
  -in atlas-<zaman>.tar.gz.enc | tar xz -C /tmp/atlas-geri
docker exec -i bizmo_atlas_postgres pg_restore -U bizmo_atlas -d bizmo_atlas --clean --if-exists < /tmp/atlas-geri/atlas.dump
```
MinIO'dan geri almak (sunucu diski kaybolduysa; yedek kullanıcısının bilgisi `backup.env`'de):
```bash
docker exec -e MC_HOST_off="$(grep -m1 '^BACKUP_OFFSITE_URL=' ~/bizmo-atlas-secrets/backup.env | cut -d= -f2-)" minio \
  mc cat off/bizmo-atlas-backups/db/atlas-<zaman>.tar.gz.enc > atlas-<zaman>.tar.gz.enc
```
`backup.sh` dump'ı canlı konteynerin içindeki `pg_dump` ile alır: istemci sürümü sunucuyla hep aynıdır. Tatbikat imajı
(`restore-drill.sh` → `PG_IMAGE`) canlıdan eski olamaz; PostgreSQL sürümü değişince ikisi birlikte güncellenir.

`ENCRYPTION_KEY` (`.env.prod`) arşive girmez; değişir ya da kaybolursa şifreli alanlar (AI anahtarları, 2FA sırları)
çözülemez: `.env.prod`'u da çevrim dışı saklayın.

## PostgreSQL 17'ye geçiş (16.15 → 17.11, Aralık 2026)

PG16 veri dizini PG17'de açılmaz; geçiş yeni birim + dump/restore ile yapıldı. Eski birim `bizmo_atlas_postgres_data`
(PG16) silinmedi: geri dönüş için en az bir ay saklanır, sonra `docker volume rm bizmo_atlas_postgres_data`.
Geçiş öncesi dump'lar: `~/bizmo-atlas-data/migration-pg17/` (`bizmo_atlas-pg16.dump`, `pg16-dumpall.sql`, satır sayıları).

Geçiş adımları (ana depodan, `main` bu değişikliği içerirken; bir dakikalık kesinti). `deploy.sh` boş birimle
çalıştırılmaz: API göçleri ve ilk yöneticiyi boş veritabanına yazar, ardından restore çakışır.
```bash
cd ~/bizmo-projects/Bizmo.HRPDR/infra/prod
M=~/bizmo-atlas-data/migration-pg17
export ATLAS_INTERNAL_CA=$HOME/bizmo-projects/bizmo.identity/infra/nginx/bizmo-internal-ca.crt
C="docker compose --env-file $HOME/bizmo-atlas-secrets/.env.prod -f compose.yml"
docker stop bizmo_atlas_portal bizmo_atlas_web bizmo_atlas_api            # yazmaları durdur
docker exec bizmo_atlas_postgres pg_dump -U bizmo_atlas -d bizmo_atlas -Fc -Z 6 > $M/bizmo_atlas-final.dump
docker stop bizmo_atlas_postgres
$C up -d --no-deps postgres          # PG16 konteyneri yerine boş PG17 (birim bizmo_atlas_pg17_data); eski birim yerinde kalır
docker exec -i bizmo_atlas_postgres pg_restore -U bizmo_atlas -d bizmo_atlas --exit-on-error < $M/bizmo_atlas-final.dump
./deploy.sh --no-build               # api/web/portal, sağlık ve duman testi (kullanıcı var: ilk yönetici adımı atlanır)
```
Geri dönüş (PG16'ya; PG17'ye yazılanlar kaybolur): geçiş öncesi `compose.yml` eski birimi bağlar.
```bash
cd ~/bizmo-projects/Bizmo.HRPDR
git show 76d17c8:infra/prod/compose.yml > /tmp/atlas-compose-pg16.yml
docker compose --project-directory infra/prod --env-file ~/bizmo-atlas-secrets/.env.prod -f /tmp/atlas-compose-pg16.yml up -d
```
Geri dönüşte tatbikat da eski imaja döner: `restore-drill.sh` PG17 imajıyla PG16 dump'ını okur, ek iş gerekmez.
