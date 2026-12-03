#!/usr/bin/env bash
# Bizmo.Atlas üretim yayını (10.0.0.30). İdempotent; her kod güncellemesinde aynı komut çalışır.
#   1) Sır dosyası denetimi (değer yazdırılmaz)   2) İmaj derleme (bizmo-atlas:prod + bizmo-atlas:<sha>)
#   3) Yığın (göçler API açılışında: prisma migrate deploy)   4) Sağlık   5) İlk yönetici (yalnız kullanıcı yoksa)
#   6) Duman testi (127.0.0.1 portları; nginx/DNS hazırsa https://atlas.bizmo.work)
# Kullanım:
#   infra/prod/deploy.sh                 derle ve yayınla
#   infra/prod/deploy.sh --no-build      yalnız ayar/sır değişikliği (konteynerleri yeniden oluşturur)
#   ATLAS_IMAGE_TAG=<sha> infra/prod/deploy.sh --no-build   önceki imaja geri dönüş
# Ortam: ATLAS_ENV_FILE (varsayılan ~/bizmo-atlas-secrets/.env.prod), ATLAS_INTERNAL_CA (Bizmo iç CA sertifikası)
set -euo pipefail
# Türkçe yerel ayarda [A-Za-z] aralıkları ve -i (I/ı) karşılaştırması bozulur
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/compose.yml"
ENV_FILE="${ATLAS_ENV_FILE:-$HOME/bizmo-atlas-secrets/.env.prod}"
export ATLAS_INTERNAL_CA="${ATLAS_INTERNAL_CA:-$HOME/bizmo-projects/bizmo.identity/infra/nginx/bizmo-internal-ca.crt}"
BUILD=1
[ "${1:-}" = "--no-build" ] && BUILD=0

log() { printf '\n== %s\n' "$*"; }
dc() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }
waitok() {
  for c in "$@"; do
    local s=yok
    for _ in $(seq 1 60); do
      s=$(docker inspect -f '{{.State.Health.Status}}' "$c" 2>/dev/null || echo yok)
      [ "$s" = healthy ] && break
      sleep 5
    done
    echo "   $c: $s"
    [ "$s" = healthy ] || { docker logs --tail 80 "$c"; exit 1; }
  done
}

log "Sırlar: $ENV_FILE"
[ -f "$ENV_FILE" ] || { echo "HATA: sır dosyası yok. Önce: infra/prod/init-secrets.sh <ilk-yönetici-e-postası>"; exit 1; }
[ "$(stat -c %a "$ENV_FILE")" = 600 ] || { echo "HATA: $ENV_FILE izni 600 olmalı (chmod 600)"; exit 1; }
for k in ATLAS_DB_PASSWORD JWT_SECRET JWT_REFRESH_SECRET ENCRYPTION_KEY ATLAS_ADMIN_EMAIL ATLAS_ADMIN_PASSWORD; do
  grep -qE "^${k}=.+" "$ENV_FILE" || { echo "HATA: $k boş (infra/prod/init-secrets.sh)"; exit 1; }
done
grep -qE '^BIZMO_ID_CLIENT_SECRET=.+' "$ENV_FILE" \
  && echo "   Bizmo.ID: istemci sırrı var" \
  || echo "   Bizmo.ID: istemci sırrı yok → giriş ekranı \"Bizmo.ID bağlı değil\", yerel giriş açık"
[ -f "$ATLAS_INTERNAL_CA" ] || { echo "HATA: iç CA sertifikası yok: $ATLAS_INTERNAL_CA (ATLAS_INTERNAL_CA ile verin)"; exit 1; }
docker network inspect bizmo-cloud-network >/dev/null 2>&1 || { echo "HATA: bizmo-cloud-network ağı yok"; exit 1; }

cd "$REPO_ROOT"
SHA="$(git rev-parse --short=12 HEAD)"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' server/package.json | head -1)"
export ATLAS_APP_VERSION="${VERSION:-0}+${SHA}"
echo "   kaynak: $BRANCH @ $SHA (sürüm $ATLAS_APP_VERSION)"
[ "$BRANCH" = main ] || echo "   UYARI: main dışından yayın ($BRANCH)"
[ -z "$(git status --porcelain --untracked-files=no)" ] || echo "   UYARI: commit edilmemiş değişiklikler imaja girer"

if [ "$BUILD" = 1 ]; then
  log "İmaj derleniyor (bizmo-atlas:prod; NEXT_PUBLIC_* ve OS_ORIGINS derlemeye gömülür)"
  mkdir -p "$HOME/bizmo-atlas-secrets/logs"
  BUILD_LOG="$HOME/bizmo-atlas-secrets/logs/build-$(date +%Y%m%d-%H%M%S).log"
  ATLAS_IMAGE_TAG=prod dc build api > "$BUILD_LOG" 2>&1 || { tail -n 60 "$BUILD_LOG"; echo "HATA: derleme ($BUILD_LOG)"; exit 1; }
  docker tag bizmo-atlas:prod "bizmo-atlas:$SHA"
  echo "   bizmo-atlas:prod = bizmo-atlas:$SHA (geri dönüş için)"
fi

log "Yığın"
dc up -d --no-build
waitok bizmo_atlas_postgres bizmo_atlas_api bizmo_atlas_web bizmo_atlas_portal

log "İlk yönetici (yalnız veritabanında kullanıcı yoksa)"
# Sırlar bu tek seferlik konteynere geçici bir env dosyasıyla (600) verilir; komut satırına ve loga yazılmaz
BOOT_ENV="$(mktemp "$(dirname "$ENV_FILE")/.bootstrap.XXXXXX")"
trap 'rm -f "$BOOT_ENV"' EXIT
{
  printf 'DATABASE_URL=postgresql://bizmo_atlas:%s@bizmo_atlas_postgres:5432/bizmo_atlas\n' \
    "$(sed -n 's/^ATLAS_DB_PASSWORD=//p' "$ENV_FILE" | head -1)"
  grep -E '^ATLAS_(ORG_NAME|ADMIN_EMAIL|ADMIN_NAME|ADMIN_PASSWORD)=' "$ENV_FILE"
} > "$BOOT_ENV"
docker run --rm --network bizmo_atlas_internal --env-file "$BOOT_ENV" -e TZ=Europe/Istanbul -e NODE_ENV=production \
  -v "$SCRIPT_DIR/bootstrap-admin.mjs:/app/server/bootstrap-admin.mjs:ro" -w /app/server \
  --entrypoint node "bizmo-atlas:${ATLAS_IMAGE_TAG:-prod}" bootstrap-admin.mjs | tail -1
rm -f "$BOOT_ENV"

log "Duman testi"
bash "$SCRIPT_DIR/smoke.sh"
echo "TAMAM: Bizmo.Atlas $ATLAS_APP_VERSION"
