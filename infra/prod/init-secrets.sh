#!/usr/bin/env bash
# Bizmo.Atlas üretim sırları: ~/bizmo-atlas-secrets/.env.prod (ATLAS_ENV_FILE ile değiştirilebilir).
# Dosya yoksa env.prod.example'dan oluşturulur; boş olan rastgele anahtarlar (DB parolası, JWT, ENCRYPTION_KEY, ilk yönetici
# parolası) üretilir. Değeri olan anahtara dokunulmaz, tekrar çalıştırmak güvenlidir. Değerler hiçbir zaman yazdırılmaz.
# Kullanım: infra/prod/init-secrets.sh [ilk-yönetici-e-postası]
set -euo pipefail
# Türkçe yerel ayarda [A-Za-z] aralıkları ve -i (I/ı) karşılaştırması bozulur
export LC_ALL=C
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${ATLAS_ENV_FILE:-$HOME/bizmo-atlas-secrets/.env.prod}"

install -d -m 700 "$(dirname "$ENV_FILE")"
if [ ! -f "$ENV_FILE" ]; then
  cp "$SCRIPT_DIR/env.prod.example" "$ENV_FILE"
  echo "Oluşturuldu: $ENV_FILE"
fi
chmod 600 "$ENV_FILE"

hex() { openssl rand -hex "$1"; }
# Anahtar dosyada yoksa eklenir, boşsa doldurulur; doluysa dokunulmaz
fill() {
  local key="$1" value="$2"
  if grep -qE "^${key}=.+" "$ENV_FILE"; then return 0; fi
  if grep -qE "^${key}=" "$ENV_FILE"; then
    # Değer yalnız hex/e-posta karakterleri içerir; sed ayıracı | ile güvenli
    sed -i "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
  echo "Yeni üretilen: $key"
}

fill ATLAS_DB_PASSWORD "$(hex 24)"
fill JWT_SECRET "$(hex 48)"
fill JWT_REFRESH_SECRET "$(hex 48)"
fill ENCRYPTION_KEY "$(hex 32)"
fill ATLAS_ADMIN_PASSWORD "$(hex 12)"
if [ -n "${1:-}" ]; then
  [[ "$1" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || { echo "HATA: geçersiz e-posta"; exit 1; }
  fill ATLAS_ADMIN_EMAIL "$1"
fi

# Denetim (değer yazdırmadan)
missing=()
for k in ATLAS_DB_PASSWORD JWT_SECRET JWT_REFRESH_SECRET ENCRYPTION_KEY ATLAS_ADMIN_EMAIL ATLAS_ADMIN_PASSWORD; do
  grep -qE "^${k}=.+" "$ENV_FILE" || missing+=("$k")
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "EKSİK: ${missing[*]} (ATLAS_ADMIN_EMAIL için: infra/prod/init-secrets.sh <e-posta>)"
  exit 1
fi
echo "Sırlar hazır: $ENV_FILE (600)"
