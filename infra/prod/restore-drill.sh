#!/usr/bin/env bash
# Bizmo.Atlas · geri yükleme tatbikatı (ayda bir; canlıya dokunmaz):
#   infra/prod/restore-drill.sh [arşiv]        (varsayılan: en yeni ~/bizmo-atlas-data/backups/atlas-*.tar.gz.enc)
#   0 5 3 * * /home/cloudadmin/bizmo-projects/Bizmo.HRPDR/infra/prod/restore-drill.sh >>/home/cloudadmin/bizmo-atlas-data/backups/logs/drill.log 2>&1
#
# Ağsız geçici PostgreSQL 17'de (canlıyla aynı imaj): arşivi çözer, SHA256SUMS'u doğrular, dump'ı yükler, son göçü ve
# bütün tabloların satır sayısını MANIFEST ile karşılaştırır. Sonuç status/atlas_restore_drill.prom'a yazılır.
set -euo pipefail
umask 077
export LC_ALL=C
DATA="${ATLAS_DATA_DIR:-$HOME/bizmo-atlas-data}"
SECRETS="${ATLAS_SECRETS_DIR:-$HOME/bizmo-atlas-secrets}"
BK="$DATA/backups"
ARCHIVE="${1:-$(ls -1 "$BK"/atlas-*.tar.gz.enc 2>/dev/null | sort | tail -1)}"
[ -f "$ARCHIVE" ] || { echo "Arşiv yok: $ARCHIVE" >&2; exit 1; }
# compose.yml'deki postgres imajıyla aynı (pg_restore sürümü dump'ı okuyabilmeli)
PG_IMAGE="${ATLAS_DRILL_PG_IMAGE:-postgres:17-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24}"
PROM="$DATA/status/atlas_restore_drill.prom"
ID="atlas-drill-$$"
TMP="$(mktemp -d)"
cleanup() { docker rm -f -v "$ID" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT
ok() { echo "  ✓ $*"; }
die() {
  echo "  ✗ $*" >&2
  install -d -m 755 "$DATA/status"
  printf '# TYPE atlas_restore_drill_last_success gauge\natlas_restore_drill_last_success 0\n' >"$PROM"
  chmod 644 "$PROM"
  exit 1
}

echo "=== $(date -Is) tatbikat: $(basename "$ARCHIVE")"
if [ -f "$ARCHIVE.sha256" ]; then
  (cd "$(dirname "$ARCHIVE")" && sha256sum -c --quiet "$(basename "$ARCHIVE").sha256") && ok "arşiv sağlaması" || die "arşiv sağlaması tutmuyor"
fi
if [ -z "${BACKUP_ENCRYPTION_KEY:-}" ]; then
  BACKUP_ENCRYPTION_KEY="$(grep -m1 -E '^BACKUP_ENCRYPTION_KEY=' "$SECRETS/backup.env" 2>/dev/null | cut -d= -f2- || true)"
  [ -n "$BACKUP_ENCRYPTION_KEY" ] || { read -r -s -p "BACKUP_ENCRYPTION_KEY: " BACKUP_ENCRYPTION_KEY; echo; }
fi
export BACKUP_ENCRYPTION_KEY
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENCRYPTION_KEY -in "$ARCHIVE" | tar -xz -C "$TMP" || die "arşiv çözülemedi"
unset BACKUP_ENCRYPTION_KEY
(cd "$TMP" && sha256sum -c --quiet SHA256SUMS) && ok "içerik sağlamaları (SHA256SUMS)" || die "içerik sağlamaları tutmuyor"
manifest() { grep -m1 -E "^$1=" "$TMP/MANIFEST" | cut -d= -f2-; }

docker run -d --name "$ID" --network none -e POSTGRES_PASSWORD="$(openssl rand -hex 16)" "$PG_IMAGE" >/dev/null
for _ in $(seq 1 60); do docker exec "$ID" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
sleep 2
docker exec -i "$ID" psql -U postgres -q -o /dev/null <"$TMP/globals.sql" 2>&1 | grep -v 'already exists' || true
docker exec -i "$ID" psql -U postgres -qc "CREATE DATABASE bizmo_atlas OWNER bizmo_atlas" >/dev/null
docker exec -i "$ID" pg_restore -U postgres -d bizmo_atlas --exit-on-error <"$TMP/atlas.dump" || die "pg_restore başarısız"
q() { docker exec "$ID" psql -U postgres -d bizmo_atlas -Atc "$1"; }
mig="$(q "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, migration_name DESC LIMIT 1")"
[ "$mig" = "$(manifest last_migration)" ] || die "son göç farklı: $mig ≠ $(manifest last_migration)"
ok "atlas.dump yüklendi (son göç $mig, sürüm $(manifest app_version))"

# MANIFEST sayımı pg_dump'tan hemen önce, ayrı anlık görüntüde alınır: arada eklenen/silinen satır (ör. süresi dolan
# giriş kodu) küçük fark yaratabilir. Eksik tablo ya da yedekte dolu olup boş gelen tablo hatadır; fark yalnız uyarıdır.
n=0 total=0 diff=0
while IFS='=' read -r key want; do
  t="${key#rows.}"
  got="$(q "SELECT count(*) FROM public.\"$t\"" 2>/dev/null)" || die "$t tablosu geri yüklemede yok"
  [ "$want" -gt 0 ] && [ "$got" -eq 0 ] && die "$t: yedek anında $want satır, geri yüklemede boş"
  [ "$got" = "$want" ] || { echo "  ! $t: $got satır (MANIFEST $want)"; diff=$((diff + 1)); }
  n=$((n + 1)); total=$((total + got))
done < <(grep -E '^rows\.' "$TMP/MANIFEST")
[ "$n" -gt 0 ] || die "MANIFEST'te tablo yok"
ok "$n tablo geri geldi, $((n - diff)) tanesinin satır sayısı MANIFEST ile birebir (toplam $total satır; kullanıcı $(manifest 'rows.User'), personel $(manifest 'rows.Personnel'))"

install -d -m 755 "$DATA/status"
printf '# HELP atlas_restore_drill_last_success Son geri yükleme tatbikatı başarılı mı\n# TYPE atlas_restore_drill_last_success gauge\natlas_restore_drill_last_success 1\n# TYPE atlas_restore_drill_last_timestamp_seconds gauge\natlas_restore_drill_last_timestamp_seconds %s\n' "$(date +%s)" >"$PROM"
chmod 644 "$PROM"
echo "Tatbikat tamam."
