# syntax=docker/dockerfile:1
# Bizmo.Atlas — tek imaj: API (server), yönetim paneli (apps/web) ve personel portalı (apps/portal).
# Hangi sürecin çalışacağını compose'daki komut seçer (ör. Bizmo demo: bizmo-demo/stack/atlas/compose.yml):
#   api    : cd server && prisma migrate deploy && node dist/index.js   (3001; /health, /health/ready)
#   web    : npm run start -w web      (3000)
#   portal : npm run start -w portal   (3002)
# NEXT_PUBLIC_* değerleri Next.js derlemesinde istemci koduna gömülür; bu yüzden ortam değişkeni değil, derleme argümanıdır:
#   NEXT_PUBLIC_API_URL     API'nin tarayıcıdan görünen kökü (ör. https://atlas.bizmo.dev; /api ve /scim ters vekille API'ye)
#   NEXT_PUBLIC_PORTAL_URL  giriş ekranındaki "Personel portalı" bağlantısı
#   OS_ORIGINS              panelin gömülebileceği Bizmo.OS çatı kökenleri (docs/BIZMO_OS.md); başlıklar derlemede yazılır,
#                           boşsa panel hiçbir çerçevede açılmaz. Çalışma anında da aynı değer verilmeli (next start yapılandırmayı okur).
# Sunucu ayarları (DATABASE_URL, JWT_*, ENCRYPTION_KEY, AUTH_MODE, BIZMO_ID_*…) çalışma anında ortamdan okunur: .env.example.
# Örnek veri aynı imajla yüklenebilir: cd server && tsx prisma/seed.ts (geliştirme bağımlılıkları imajda kalır; PATH'te).

FROM node:20-bookworm-slim AS build
# Prisma sorgu motoru OpenSSL ister
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false
# Önce bağımlılıklar (kaynak değişince yeniden kurulmasın). packages/ tümüyle ve tsconfig.base.json: @bizmo/theme "file:" bağımlılığı ve
# kök postinstall'un derlediği @ph/shared kaynakları kurulumda gerekir.
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY apps/portal/package.json apps/portal/
COPY server/package.json server/
COPY packages ./packages
RUN npm ci --no-audit --no-fund
COPY . .
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_PORTAL_URL
ARG OS_ORIGINS
RUN test -n "$NEXT_PUBLIC_API_URL" || { echo "NEXT_PUBLIC_API_URL derleme argümanı gerekli"; exit 1; }
RUN npm run prisma:generate -w server \
  && npm run build \
  && rm -rf apps/web/.next/cache apps/portal/.next/cache

FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false \
    PATH=/app/server/node_modules/.bin:/app/node_modules/.bin:$PATH
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000 3001 3002
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "cd server && prisma migrate deploy && exec node dist/index.js"]
