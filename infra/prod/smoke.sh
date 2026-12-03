#!/usr/bin/env bash
# Bizmo.Atlas üretim duman testi (deploy.sh sonunda çalışır; tek başına da çalıştırılabilir).
# Önce 127.0.0.1 portları (8780 web, 8781 api, 8782 portal); sonra nginx üzerinden https (iç DNS kaydı henüz yoksa
# curl --resolve ile 10.0.0.30'a yönlendirilir). Herhangi bir denetim başarısızsa çıkış kodu 1.
set -uo pipefail
# Türkçe yerel ayarda [A-Za-z] aralıkları ve -i (I/ı) karşılaştırması bozulur
export LC_ALL=C
HOST_IP="${ATLAS_HOST_IP:-10.0.0.30}"
EXPECT_FA="frame-ancestors 'self' https://os.bizmo.works https://os.bizmo.work"
fail=0
ok()  { printf '   ✓ %s\n' "$*"; }
bad() { printf '   ✗ %s\n' "$*"; fail=1; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }

echo "-- yerel portlar"
[ "$(code http://127.0.0.1:8781/health)" = 200 ] && ok "api /health 200" || bad "api /health"
[ "$(code http://127.0.0.1:8781/health/ready)" = 200 ] && ok "api /health/ready 200" || bad "api /health/ready"
[ "$(code http://127.0.0.1:8780/login)" = 200 ] && ok "web /login 200" || bad "web /login"
c=$(code http://127.0.0.1:8782/); [[ "$c" =~ ^(200|307|308)$ ]] && ok "portal / $c" || bad "portal / $c"
mode=$(curl -s --max-time 10 http://127.0.0.1:8781/api/auth/mode)
[[ "$mode" == *'"mode":"hybrid"'* ]] && ok "AUTH_MODE hybrid ($mode)" || bad "auth/mode: $mode"

echo "-- https (nginx)"
for h in atlas.bizmo.work atlas-portal.bizmo.work; do
  if getent hosts "$h" >/dev/null; then R=(); src="DNS"; else R=(--resolve "$h:443:$HOST_IP"); src="--resolve $HOST_IP (iç DNS kaydı yok)"; fi
  if [ "$h" = atlas.bizmo.work ]; then
    hdr=$(curl -sS -D - -o /dev/null --max-time 10 "${R[@]}" "https://$h/login" 2>&1) || { bad "$h: bağlantı yok [$src]"; continue; }
    st=$(printf '%s' "$hdr" | awk 'NR==1{print $2}')
    [ "$st" = 200 ] && ok "https://$h/login 200 [$src]" || bad "https://$h/login $st"
    printf '%s' "$hdr" | grep -qiF "$EXPECT_FA" && ok "CSP: $EXPECT_FA" || bad "CSP frame-ancestors beklenen değil"
    printf '%s' "$hdr" | grep -qi '^x-frame-options' && bad "X-Frame-Options gönderiliyor (çerçeve kırılır)" || ok "X-Frame-Options yok"
    [ "$(code "${R[@]}" "https://$h/health/ready")" = 200 ] && ok "https://$h/health/ready 200" || bad "https://$h/health/ready"
    [ "$(code "${R[@]}" "https://$h/api/docs")" = 404 ] && ok "/api/docs 404" || bad "/api/docs kapalı değil"
  else
    c=$(code "${R[@]}" "https://$h/"); [[ "$c" =~ ^(200|307|308)$ ]] && ok "https://$h/ $c [$src]" || bad "https://$h/ $c"
  fi
done
exit $fail
