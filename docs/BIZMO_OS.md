# Bizmo.OS içinde açılış

Bizmo.Atlas yönetim paneli (`apps/web`) Bizmo.OS çatısında **çerçeve** (iframe) katmanında açılır. Katalog kaydı
Bizmo.OS deposundadır (`apps/bff/src/catalog/apps.ts`, kimlik `atlas`). Personel portalı (`apps/portal`) çatıda
yoktur ve hiçbir yerde gömülemez.

## Kim görür

Bizmo.OS Atlas'ı yalnız token'ında `bizmo-atlas` istemcisinin `access` rolü (`resource_access.bizmo-atlas.roles`
içinde `access`) olan kişiye gösterir. Rolü olmayan kişi Atlas'ı menüde, "Tüm Uygulamalar"da ya da "Yolda"
listesinde görmez ve erişim talebi açamaz (kayıtta `requestable: false`). Erişim Bizmo.ID panelinden verilir;
Atlas'ta yönetici hesabı ve rolü ayrıca açılır (otomatik hesap yok, [BIZMO_ID.md](BIZMO_ID.md)).

## Adresler

| Ortam | Atlas (`APP_URL`) | Çatı (`OS_ORIGINS`) | Bizmo.OS tarafı |
|---|---|---|---|
| Üretim | `https://atlas.bizmo.work` | `https://os.bizmo.works,https://os.bizmo.work` | Katalog varsayılanı |
| Demo | `https://atlas.bizmo.dev` | `https://os.bizmo.dev` | `APPS_BASE_DOMAIN=bizmo.dev` adresi kendiliğinden taşır |

Bizmo.OS'ta adres tek tek `APP_URL_ATLAS`, katman `APP_TIER_ATLAS` (`frame` / `link`) ile değiştirilir. Çatının CSP'si
(`frame-src`) katalogdaki çerçeve kökenlerinden kurulur; ayrıca ayar gerekmez.

## Atlas tarafında gerekenler

1. **`OS_ORIGINS`** (`apps/web/.env.local` ya da derleme ortamı): Next.js güvenlik başlıklarını **derleme anında**
   yazar. Değer `next build` sırasında verilmeli, değişince yeniden derlenmelidir. Doluysa panel
   `Content-Security-Policy: frame-ancestors 'self' <kökenler>` gönderir ve `X-Frame-Options` göndermez; boşsa
   `frame-ancestors 'none'` + `X-Frame-Options: DENY` (bugünkü davranış). Yalnız https kökeni kabul edilir (yerelde
   `http://localhost`); yol, joker ya da geçersiz değer derlemeyi durdurur.
2. **Bizmo.ID ile giriş** (`AUTH_MODE=hybrid` ya da `central`): çerçevedeki giriş Bizmo.ID'ye çerçevenin içinde gider
   ve döner. Bizmo.ID realm'inin giriş sayfası `frame-ancestors` listesinde çatı kökeni olmalıdır (üretimde
   `os.bizmo.works` Bizmo.OS kurulumunda eklendi; demoda `os.bizmo.dev` ilk denemede doğrulanmalı).
3. API (`atlas-api`) çerçevede açılmaz; değişiklik gerekmez. CORS `CORS_ORIGINS` = Atlas'ın kendi kökenleridir,
   çatı eklenmez (çatı Atlas API'sini çağırmaz).

## Oturum ve çerezler: aynı site koşulu

Atlas'ın yönetici oturumu `SameSite=Strict` refresh çerezi, Bizmo.ID girişi `SameSite=Lax` bağlama çereziyle
(`ph_sso_bind`) çalışır. Tarayıcı bu çerezleri çerçevede yalnız çatı ile Atlas **aynı sitedeyse** gönderir:

| Çatı | Atlas | Site | Çerçevede oturum |
|---|---|---|---|
| `os.bizmo.dev` | `atlas.bizmo.dev` | aynı (`bizmo.dev`) | Çalışır |
| `os.bizmo.work` (Bizmo.OS alan adı taşıması, Faz 3.2) | `atlas.bizmo.work` | aynı (`bizmo.work`) | Çalışır |
| `os.bizmo.works` (bugünkü üretim çatısı) | `atlas.bizmo.work` | **farklı** | Çalışmaz: refresh ve bağlama çerezi gönderilmez, her açılışta giriş ekranı gelir, Bizmo.ID dönüşü reddedilir |

Üretimde çatı `os.bizmo.work`'e taşınana kadar seçenekler:

- Bizmo.OS'ta `APP_TIER_ATLAS=link`: Atlas yeni sekmede açılır, çerezler birinci taraftır.
- Bizmo.ID imzalı oturum devri (Bizmo.OS `backend.sessionHandoff` + `/integ/v1/session-handoffs` + köprü
  `auth.handoff.request`), HelpDesk ve Todo'daki gibi. Atlas'ta henüz yok; çerez politikası (`SameSite=None`)
  değişikliğiyle birlikte ayrı iş olarak ele alınmalıdır.

Çerez ayarları bilerek değiştirilmedi: `SameSite=None` refresh çerezini her siteden gelen isteğe açardı.

## Bilinen sınırlar

- Köprü (`@bizmo-os/bridge`) yok: tema, dil ve başlık çatıdan gelmez; çatı çerçevenin köşesinde "Yeni sekmede aç"
  bağlantısı gösterir.
- Çerçevede oturum yoksa Atlas giriş ekranı görünür; Bizmo.ID ile giriş düğmesi Bizmo.ID oturumu açık olduğu için
  şifre sormadan döner (aynı site koşulunda). Çatının "çerçevede şifre formu gösterme" kuralı (Bizmo.OS
  `API-Guide.md` §2.4) oturum devri gelince sağlanır.
