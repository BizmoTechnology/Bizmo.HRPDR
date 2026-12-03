# Bizmo.HelpDesk ile Destek Talepleri

Bizmo.Atlas kullanıcıları uygulamadan çıkmadan Bizmo ekosisteminin ortak destek merkezi **Bizmo.HelpDesk**'e
talep açar ve taleplerinin durumunu izler. Genel sözleşme: `Bizmo.HelpDesk/README.md` ("Bir yazılımı bağlamak"),
`Bizmo.HelpDesk/API-Guide.md` §2.2 `/ingest/v1` ve §8 (SDK kopyası).

## Kullanıcı tarafı

| Yer | Erişim | Ne yapılır |
|---|---|---|
| Yönetim paneli › **Sistem › Destek** (`/support`) | Kenar çubuğu, komut paleti, üst bardaki can simidi düğmesi | Talep oluştur (tür, başlık, açıklama, aciliyet), Taleplerim |
| Personel portalı › Panelim › can simidi düğmesi (`/support`) | Giriş yapmış personel | Aynı form ve Taleplerim |

- Talep türleri: **Hata** (`bug`), **Öneri** (`feature`), **Soru** (`question`). Aciliyet: Düşük/Orta/Yüksek/Kritik (varsayılan Orta).
- Başarıda talep kodu gösterilir (ör. `DST-2026-00412`). Hesap Bizmo.ID'ye bağlıysa "Destek Merkezi'nde aç" bağlantısı da çıkar.
- Üst bardaki düğme bulunulan sayfayı `?from=` ile forma taşır; "Teknik bilgileri ekle" işaretliyse sayfa yolu
  (kayıt kimlikleri `:id`'ye çevrilir, sorgu dizesi atılır), tarayıcı, ekran boyutu ve dil talebe tanılama olarak eklenir.
- Bağlantı kurulmamışsa form yerine "Destek Merkezi bağlantısı kurulmamış" uyarısı görünür; sistem yöneticisine
  (SUPER_ADMIN/ADMIN) hangi ortam değişkenlerinin eksik olduğu söylenir. Geçmiş talepler listelenmeye devam eder.

## Sunucu (`server/src/modules/helpdesk`)

| Yöntem | Yol | Kimlik | Açıklama |
|---|---|---|---|
| GET | `/api/helpdesk/status` | Yönetici (her rol) | `{ enabled, linked }` |
| POST | `/api/helpdesk/tickets` | Yönetici | Talep oluşturur → `201 { code, status, statusLabel, url }`. Kişi başına saatte 10 |
| GET | `/api/helpdesk/tickets` | Yönetici | Taleplerim: son 20 talep; açık olanların (en çok 10) durumu HelpDesk'ten yenilenir |
| GET/POST | `/api/portal/helpdesk/...` | Personel (portal token) | Aynı uçlar, talep sahibi personel |

- **Talep sahibi oturumdan gelir**, tarayıcının gönderdiği kişi bilgisine güvenilmez (şema `.strict()`; `requester` alanı reddedilir).
  - Hesap Bizmo.ID'ye bağlıysa (`externalProvider = "bizmo-id"`): `requester.sub` = Bizmo.ID `sub`. Talep kişinin Destek Merkezi hesabında da görünür.
  - Bağlı değilse yerel kimlik: `atlas:user:<User.id>` / `atlas:personnel:<Personnel.id>`. HelpDesk ingest `sub` olarak
    herhangi bir dizeyi kabul eder; bu kişi Destek Merkezi'ne giremez, durumu Atlas'taki Taleplerim'den izler.
- Gönderilenler: tür, başlık, açıklama, aciliyet, `channel: "sdk"`, `category` (`yonetim-paneli` / `personel-portali`),
  `version` (`APP_VERSION` ya da `server/package.json`), `environment`, kişisel veri içermeyen `context`
  (uygulama, kurum kısa adı, rol, kimlik türü) ve temizlenmiş `diagnostics`. HelpDesk açıklamayı ve bağlamı ayrıca maskeler.
- **Çift talep yok:** Tarayıcı form başına bir `Idempotency-Key` gönderir; `externalRef = atlas:<app>:<kişi>:<anahtar>`,
  SDK bundan `ticket:<externalRef>` idempotency anahtarını türetir. Zaman aşımından sonra yeniden gönderim aynı kodu döndürür.
- **Hatalar:** HelpDesk'e ulaşılamazsa ya da 5xx → `502 HELPDESK_UNAVAILABLE` (bir yeniden deneme sonrası);
  anahtar geçersiz → `502 HELPDESK_AUTH` (günlüğe yazılır); HelpDesk doğrulaması → `400 HELPDESK_REJECTED`;
  HelpDesk hız sınırı → `429 HELPDESK_BUSY`; Atlas sınırı → `429 HELPDESK_RATE_LIMITED`; ayar yok → `503 HELPDESK_DISABLED`.
- **Taleplerim izi:** Ingest API'si kişiye göre liste vermediği için `HelpdeskTicket` tablosu (migration
  `20261204120000_helpdesk_tickets`) yalnız kod, başlık, tür, aciliyet ve son bilinen durumu tutar. Talebin kendisi HelpDesk'tedir.

### SDK kopyası

`@bizmo/helpdesk-sdk` npm'e çıkmaz; HelpDesk'in eşitleme betiğiyle kopyalanır. Atlas sunucusu `tsc` ile derleyip
`node dist` çalıştırdığı için kopya diğer projelerdeki `packages/helpdesk-sdk` yerine sunucunun içindedir:

```bash
node ../Bizmo.HelpDesk/scripts/sync-sdk.mjs --into server/src/vendor/helpdesk-sdk
```

Kopya **elle düzenlenmez** (`.helpdesk-sdk-lock.json` dosya özetlerini tutar; fark varsa betik durur). Değişiklik
HelpDesk deposunda yapılır, sonra betik yeniden çalıştırılır. `src/browser.ts` DOM tipleri istediği için
`server/tsconfig*.json`'da derleme dışıdır; sunucu yalnız `src/server.ts`'i (`createHelpDeskClient`, `STATUS_LABELS`) kullanır.

## Yapılandırma (`server/.env`)

```env
HELPDESK_URL=https://helpdesk.bizmo.work      # aynı makinede: http://127.0.0.1:8501
HELPDESK_KEY=                                  # ingest kapsamlı ürün anahtarı (hdk_…); depoya koymayın
HELPDESK_PUBLIC_URL=https://helpdesk.bizmo.work # talep bağlantıları (boşsa HELPDESK_URL)
HELPDESK_ENVIRONMENT=prod                      # boşsa NODE_ENV'den
APP_VERSION=                                   # boşsa server/package.json sürümü
```

Anahtar yalnız sunucudadır; tarayıcıya ve API yanıtlarına gitmez.

## HelpDesk tarafında ürün kaydı ve anahtar (bir kez)

Destek Merkezi'nde **ürün yazma** (`product.write`) ve **entegrasyon** (`admin.integrations`) yetkisi olan bir
personel oturumu gerekir:

1. Destek Merkezi › **Ürünler › Yeni ürün**: kısa ad `atlas`, ad `Bizmo.Atlas`, depo `BizmoTechnology/Bizmo.HRPDR`
   (kısa ad değiştirilirse yalnız HelpDesk'teki görünüm değişir; Atlas kodu kısa adı kullanmaz, anahtar ürünü belirler).
2. Ürün › **Entegrasyon** › yeni entegrasyon: tür **Ingest anahtarı**, etiket `Atlas sunucusu`, kapsam yalnız `ingest`.
3. Gösterilen `hdk_…` anahtarı (yalnız bir kez görünür) doğrudan sunucudaki `server/.env` dosyasına `HELPDESK_KEY=`
   olarak yazın; sohbete, depoya ya da bilet açıklamasına yapıştırmayın.
4. API'yi yeniden başlatın. Günlükte "Bizmo.HelpDesk bağlı değil" satırı çıkmamalı; panelde **Sistem › Destek** formu açılır.
5. İptal: Ürün › Entegrasyon'dan anahtarı iptal edin; Atlas `502 HELPDESK_AUTH` döner ve kullanıcıya "Destek Merkezi
   bağlantısı reddedildi" yazar.

## Yerel doğrulama

Testler HelpDesk'e gitmez (`npm test -w server`, `src/modules/helpdesk/helpdesk.test.ts`, sahte fetch). Elle
denemek için yerel bir HelpDesk (`Bizmo.HelpDesk`'te `pnpm dev`) ya da ingest uçlarını taklit eden küçük bir sunucu
kullanın; **canlı HelpDesk'e deneme talebi açmayın**.
