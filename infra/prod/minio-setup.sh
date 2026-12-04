#!/usr/bin/env bash
# Bizmo.Atlas · yedeklerin dış kopyası için ortak MinIO hazırlığı (bir kez; tekrar çalıştırmak güvenli).
#   infra/prod/minio-setup.sh
# Bizmo Cloud'un `minio` konteynerindeki mc ile çalışır (Bizmo.HelpDesk infra/prod/minio-setup.sh düzeni). Yönetici
# bilgisi konteynerin kendi ortamından (MINIO_ROOT_USER/PASSWORD) konteyner içinde okunur: betik görmez, yazdırmaz,
# saklamaz. Başka bir yönetici kullanılacaksa MINIO_ADMIN_USER ve MINIO_ADMIN_PASSWORD verilir.
#
#   kova bizmo-atlas-backups        gece yedekleri · sürümleme açık · nesneler 400 gün sonra silinir
#                                   (yerel saklama en çok 12 ay; MinIO verisi ayrı diskte: /media/cloudadmin/Cloud)
#   kullanıcı bizmo-atlas-backup    yalnız bu kovaya yazma, okuma ve listeleme; silme yetkisi yok
# Sonuç ~/bizmo-atlas-secrets/backup.env'e yazılır: BACKUP_OFFSITE_URL, BACKUP_OFFSITE_PATH, BACKUP_OFFSITE_CONTAINER.
set -euo pipefail
umask 077
export LC_ALL=C
SECRETS="${ATLAS_SECRETS_DIR:-$HOME/bizmo-atlas-secrets}"
BENV="$SECRETS/backup.env"
MINIO="${MINIO_CONTAINER:-minio}"
BUCKET="${ATLAS_BACKUP_BUCKET:-bizmo-atlas-backups}"
BKUSER="${ATLAS_BACKUP_MINIO_USER:-bizmo-atlas-backup}"
EXPIRE_DAYS="${ATLAS_BACKUP_EXPIRE_DAYS:-400}"
val() { grep -m1 -E "^$1=" "$BENV" 2>/dev/null | cut -d= -f2- || true; }

docker ps --format '{{.Names}}' | grep -qx "$MINIO" || { echo "HATA: $MINIO konteyneri çalışmıyor"; exit 1; }
install -d -m 700 "$SECRETS"
touch "$BENV" && chmod 600 "$BENV"

# mc yönetici bilgisi yalnız konteyner içinde, tek komutluk ortam değişkeniyle; kalıcı alias yazılmaz
adm() {
  if [ -n "${MINIO_ADMIN_USER:-}" ]; then
    docker exec -i -e MC_HOST_a="http://$MINIO_ADMIN_USER:${MINIO_ADMIN_PASSWORD:?MINIO_ADMIN_PASSWORD gerekli}@127.0.0.1:9000" "$MINIO" mc "$@"
  else
    docker exec -i "$MINIO" sh -c 'MC_HOST_a="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000" exec mc "$@"' mc "$@"
  fi
}

adm mb --ignore-existing "a/$BUCKET" >/dev/null
adm version enable "a/$BUCKET" >/dev/null
if ! adm ilm rule ls "a/$BUCKET" 2>/dev/null | grep -q "$EXPIRE_DAYS"; then
  adm ilm rule add --expire-days "$EXPIRE_DAYS" --noncurrent-expire-days 30 "a/$BUCKET" >/dev/null
fi

policy="$(cat <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:PutObject","s3:GetObject"],"Resource":["arn:aws:s3:::$BUCKET/*"]},
 {"Effect":"Allow","Action":["s3:ListBucket","s3:GetBucketLocation"],"Resource":["arn:aws:s3:::$BUCKET"]}]}
JSON
)"
printf '%s' "$policy" | docker exec -i "$MINIO" sh -c 'cat >/tmp/atlas-backup-policy.json'
adm admin policy create a "$BKUSER" /tmp/atlas-backup-policy.json >/dev/null
docker exec "$MINIO" rm -f /tmp/atlas-backup-policy.json

secret="$(val BACKUP_OFFSITE_URL | sed -nE 's#^http://[^:]+:([^@]+)@.*#\1#p')"
[ -n "$secret" ] || secret="$(openssl rand -hex 24)"
# Parola komut satırına girmez: stdin'den okunur
printf '%s\n' "$secret" | if [ -n "${MINIO_ADMIN_USER:-}" ]; then
  docker exec -i -e MC_HOST_a="http://$MINIO_ADMIN_USER:$MINIO_ADMIN_PASSWORD@127.0.0.1:9000" "$MINIO" sh -c 'read -r s; mc admin user add a "$0" "$s"' "$BKUSER"
else
  docker exec -i "$MINIO" sh -c 'read -r s; MC_HOST_a="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000" mc admin user add a "$0" "$s"' "$BKUSER"
fi >/dev/null
adm admin policy attach a "$BKUSER" --user "$BKUSER" >/dev/null 2>&1 || true

# backup.env: eski BACKUP_OFFSITE_* satırları atılır, yenileri yazılır (diğer satırlar korunur)
tmp="$(mktemp "$SECRETS/.backup.env.XXXXXX")"
grep -vE '^BACKUP_OFFSITE_(URL|PATH|CONTAINER)=' "$BENV" >"$tmp" || true
printf 'BACKUP_OFFSITE_URL=http://%s:%s@127.0.0.1:9000\nBACKUP_OFFSITE_PATH=%s/db\nBACKUP_OFFSITE_CONTAINER=%s\n' \
  "$BKUSER" "$secret" "$BUCKET" "$MINIO" >>"$tmp"
chmod 600 "$tmp" && mv -f "$tmp" "$BENV"

echo "MinIO hazır: kova $BUCKET (sürümleme açık, $EXPIRE_DAYS gün), kullanıcı $BKUSER (yalnız yazma/okuma/listeleme); $BENV güncellendi"
