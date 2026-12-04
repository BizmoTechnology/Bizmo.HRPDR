#!/usr/bin/env bash
# Bizmo.Atlas · gece yedeği (cron, 02:55; Bizmo.HelpDesk/Bizmo.Loop infra/prod/backup.sh düzeni):
#   55 2 * * * /home/cloudadmin/bizmo-projects/Bizmo.HRPDR/infra/prod/backup.sh
#
# Tek şifreli arşiv: ~/bizmo-atlas-data/backups/atlas-<zaman>.tar.gz.enc (+ .sha256)
#   atlas.dump   pg_dump -Fc (bizmo_atlas)   globals.sql  roller   MANIFEST  sürüm, son göç, tüm tabloların satır sayısı
# Atlas sunucusu dosya yazmaz (raporlar istekte üretilir): kalıcı veri yalnız PostgreSQL'dedir.
# Arşiv anahtarı: ~/bizmo-atlas-secrets/backup.env → BACKUP_ENCRYPTION_KEY (ilk çalıştırmada üretilir; çevrim dışı saklayın).
# Uygulamanın ENCRYPTION_KEY'i (AI anahtarları, 2FA sırları) arşive girmez: .env.prod ayrıca çevrim dışı saklanır.
# Saklama: KEEP_DAILY gün her gün, KEEP_WEEKS hafta pazar, KEEP_MONTHS ay her ayın 1'i.
# Dış kopya: backup.env'de BACKUP_OFFSITE_URL (mc alias URL'si) ve BACKUP_OFFSITE_PATH (kova/önek) varsa (kurulum: minio-setup.sh);
#   BACKUP_OFFSITE_CONTAINER tanımlıysa o konteynerdeki mc kullanılır (ör. minio, URL http://…@127.0.0.1:9000).
#   Yoksa uyarı yazılır, yedek yalnız bu sunucuda kalır.
# İzleme: ~/bizmo-atlas-data/status/atlas_backup.prom (textfile biçimi).
# Açmak: openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENCRYPTION_KEY -in X.tar.gz.enc | tar xz
# Geri yükleme tatbikatı: infra/prod/restore-drill.sh
set -euo pipefail
umask 077
export LC_ALL=C

DATA="${ATLAS_DATA_DIR:-$HOME/bizmo-atlas-data}"
SECRETS="${ATLAS_SECRETS_DIR:-$HOME/bizmo-atlas-secrets}"
BK="$DATA/backups"
ENVF="$SECRETS/backup.env"
KEEP_DAILY="${KEEP_DAILY:-14}"
KEEP_WEEKS="${KEEP_WEEKS:-8}"
KEEP_MONTHS="${KEEP_MONTHS:-12}"
PG="${ATLAS_PG_CONTAINER:-bizmo_atlas_postgres}"
DB="${ATLAS_DB:-bizmo_atlas}"
DBU="${ATLAS_DB_USER:-bizmo_atlas}"
PROM="$DATA/status/atlas_backup.prom"

mkdir -p "$BK/logs"
install -d -m 755 "$DATA/status"
for f in "$BK/logs"/*.log; do [ -f "$f" ] && [ "$(stat -c %s "$f")" -gt 5242880 ] && mv -f "$f" "$f.1"; done
[ -t 1 ] || exec >>"$BK/logs/backup.log" 2>&1
exec 9>"$BK/.lock"
flock -n 9 || { echo "$(date -Is) başka bir yedek sürüyor"; exit 1; }

STAMP="$(date +%Y%m%d-%H%M%S)"
WORK="$BK/.work-$STAMP"
started=$(date +%s)
echo "=== $(date -Is) başladı"

prom() {
  local ok="$1" size="${2:-0}" off="${3:-0}" last_ok
  last_ok=$(awk '/^atlas_backup_last_success_timestamp_seconds /{print $2}' "$PROM" 2>/dev/null || true)
  [ "$ok" = 1 ] && last_ok=$(date +%s)
  {
    echo "# HELP atlas_backup_last_success_timestamp_seconds Son başarılı Atlas yedeğinin zamanı"
    echo "# TYPE atlas_backup_last_success_timestamp_seconds gauge"
    echo "atlas_backup_last_success_timestamp_seconds ${last_ok:-0}"
    echo "# TYPE atlas_backup_last_run_success gauge"
    echo "atlas_backup_last_run_success $ok"
    echo "# TYPE atlas_backup_last_size_bytes gauge"
    echo "atlas_backup_last_size_bytes $size"
    echo "# TYPE atlas_backup_last_duration_seconds gauge"
    echo "atlas_backup_last_duration_seconds $(( $(date +%s) - started ))"
    echo "# TYPE atlas_backup_offsite_copied gauge"
    echo "atlas_backup_offsite_copied $off"
  } >"$PROM.tmp" && chmod 644 "$PROM.tmp" && mv "$PROM.tmp" "$PROM"
}
fail() { echo "$(date -Is) HATA (satır $1)"; rm -rf "$WORK" "$BK"/atlas-*.part; prom 0; }
trap 'fail $LINENO' ERR

install -d -m 700 "$SECRETS"
touch "$ENVF" && chmod 600 "$ENVF"
if ! grep -qE '^BACKUP_ENCRYPTION_KEY=.' "$ENVF"; then
  printf 'BACKUP_ENCRYPTION_KEY=%s\n' "$(openssl rand -base64 48 | tr -d '\n')" >>"$ENVF"
  echo "UYARI: yeni BACKUP_ENCRYPTION_KEY üretildi ($ENVF) — çevrim dışı ve bizmo.system kasasında saklayın; o olmadan yedekler açılamaz."
fi
val() { grep -m1 -E "^$1=" "$ENVF" | cut -d= -f2- || true; }
export BACKUP_ENCRYPTION_KEY="$(val BACKUP_ENCRYPTION_KEY)"

mkdir -p "$WORK"
psql() { docker exec -i "$PG" psql -U "$DBU" -d "$DB" -Atq "$@"; }
{
  echo "created_at=$(date -Is)"
  echo "host=$(hostname)"
  echo "postgres=$(psql -c 'SHOW server_version')"
  echo "api_image=$(docker inspect -f '{{.Config.Image}} {{.Image}}' bizmo_atlas_api 2>/dev/null || echo -)"
  echo "app_version=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' bizmo_atlas_api 2>/dev/null | sed -n 's/^APP_VERSION=//p')"
  echo "last_migration=$(psql -c 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, migration_name DESC LIMIT 1')"
  # Tüm tabloların kesin satır sayısı (tatbikat hepsini karşılaştırır; şema büyüdükçe liste kendiliğinden güncel kalır)
  psql -c "SELECT 'rows.' || table_name || '=' ||
             (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
           FROM information_schema.tables
           WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
} >"$WORK/MANIFEST"

docker exec "$PG" pg_dump -U "$DBU" -d "$DB" -Fc -Z 6 >"$WORK/atlas.dump"
docker exec "$PG" pg_dumpall -U "$DBU" --globals-only >"$WORK/globals.sql"
docker exec -i "$PG" pg_restore -l <"$WORK/atlas.dump" >/dev/null
(cd "$WORK" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)

ARCHIVE="$BK/atlas-$STAMP.tar.gz.enc"
tar -C "$WORK" -cz . | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_ENCRYPTION_KEY -out "$ARCHIVE.part"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENCRYPTION_KEY -in "$ARCHIVE.part" | tar -tz >/dev/null
mv "$ARCHIVE.part" "$ARCHIVE"
(cd "$BK" && sha256sum "$(basename "$ARCHIVE")" >"$(basename "$ARCHIVE").sha256")
tables=$(grep -c '^rows\.' "$WORK/MANIFEST")
rm -rf "$WORK"
size=$(stat -c %s "$ARCHIVE")
echo "Arşiv: $(basename "$ARCHIVE") ($(du -h "$ARCHIVE" | cut -f1)), $tables tablo"

# Dış kopya (isteğe bağlı): mc ile, tercihen yalnız yazma yetkili bir kullanıcı
off_ok=0
off_url="$(val BACKUP_OFFSITE_URL)" off_path="$(val BACKUP_OFFSITE_PATH)" off_container="$(val BACKUP_OFFSITE_CONTAINER)"
if [ -n "$off_url" ] && [ -n "$off_path" ]; then
  export MC_HOST_off="$off_url"
  off_ok=1
  for f in "$(basename "$ARCHIVE")" "$(basename "$ARCHIVE").sha256"; do
    if [ -n "$off_container" ]; then
      docker exec -i -e MC_HOST_off "$off_container" mc pipe --quiet "off/$off_path/$f" <"$BK/$f" || { off_ok=0; break; }
    else
      docker run --rm -i -e MC_HOST_off --network host minio/mc:latest pipe --quiet "off/$off_path/$f" <"$BK/$f" || { off_ok=0; break; }
    fi
  done
  unset MC_HOST_off
  echo "Dış kopya: $off_ok"
else
  echo "UYARI: dış kopya yapılandırılmadı (BACKUP_OFFSITE_URL/BACKUP_OFFSITE_PATH) — yedek yalnız bu sunucuda."
fi

python3 - "$BK" "$KEEP_DAILY" "$KEEP_WEEKS" "$KEEP_MONTHS" <<'PY'
import datetime as dt, os, re, sys
bk, daily, weeks, months = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
now = dt.datetime.now()
for f in sorted(os.listdir(bk)):
    m = re.fullmatch(r"atlas-(\d{8}-\d{6})\.tar\.gz\.enc", f)
    if not m: continue
    t = dt.datetime.strptime(m.group(1), "%Y%m%d-%H%M%S")
    age = (now - t).days
    if age < daily or (age < weeks * 7 and t.weekday() == 6) or (age < months * 31 and t.day == 1): continue
    for p in (f, f + ".sha256"):
        if os.path.exists(os.path.join(bk, p)): os.remove(os.path.join(bk, p))
    print("silindi (saklama süresi doldu):", f)
PY

prom 1 "$size" "$off_ok"
echo "=== $(date -Is) bitti ($(( $(date +%s) - started )) sn)"
