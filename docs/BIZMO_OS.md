# Bizmo.OS içinde açılış

Bizmo.Atlas yönetim paneli (`apps/web`) Bizmo.OS çatısında **çerçeve** (iframe) katmanında açılır. Katalog kaydı
Bizmo.OS deposundadır (`apps/bff/src/catalog/apps.ts`, kimlik `atlas`). Personel portalı (`apps/portal`) çatıda
yoktur ve hiçbir yerde gömülemez.

## Kim görür

Bizmo.OS Atlas'ı yalnız token'ında `bizmo-atlas` istemcisinin `access` rolü (`resource_access.bizmo-atlas.roles`
içinde `access`) olan kişiye gösterir. Rolü olmayan kişi Atlas'ı menüde, "Tüm Uygulamalar"da ya da "Yolda"
listesinde görmez ve erişim talebi açamaz (kayıtta `requestable: false`). Erişim Bizmo.ID panelinden verilir;
Atlas'ta yönetici hesabı ve rolü ayrıca açılır ([BIZMO_ID.md](BIZMO_ID.md)).

## Adresler

| Ortam | Atlas (`APP_URL`) | Çatı (`OS_ORIGINS`) | Bizmo.OS tarafı |
|---|---|---|---|
| Üretim | `https://atlas.bizmo.work` | `https://os.bizmo.works,https://os.bizmo.work` | Katalog varsayılanı |
| Demo | `https://atlas.bizmo.dev` | `https://os.bizmo.dev` | `APPS_BASE_DOMAIN=bizmo.dev` adresi kendiliğinden taşır |

Bizmo.OS'ta adres tek tek `APP_URL_ATLAS`, katman `APP_TIER_ATLAS` (`frame` / `link`), devir ucu `APP_HANDOFF_ATLAS`
(varsayılan `http://bizmo-atlas-api:3001`) ile değiştirilir. Çatının CSP'si
(`frame-src`) katalogdaki çerçeve kökenlerinden kurulur; ayrıca ayar gerekmez.

## Atlas tarafında gerekenler

1. **`OS_ORIGINS`**, iki yerde aynı değerle:
   - **Web derlemesi** (`apps/web`): Next.js güvenlik başlıklarını **derleme anında** yazar; değer `next build`
     sırasında verilmeli, değişince yeniden derlenmelidir. Doluysa panel `Content-Security-Policy: frame-ancestors
     'self' <kökenler>` gönderir ve `X-Frame-Options` göndermez; boşsa `frame-ancestors 'none'` + `X-Frame-Options:
     DENY`. Aynı liste çerçeve köprüsüne (`NEXT_PUBLIC_OS_ORIGINS`) yazılır: köprü yalnız bu kökenlerle konuşur.
     Yalnız https kökeni kabul edilir (yerelde `http://localhost`); yol, joker ya da geçersiz değer derlemeyi durdurur.
   - **API** (`server`, çalışırken okunur): oturum devri kodu yalnız bu çatı kökenlerine verilir. Boşsa devir kapalıdır
     (`/integ/v1/session-handoffs` 404).
2. **Bizmo.ID bağlı** (`AUTH_MODE=hybrid` ya da `central`, `BIZMO_ID_*` dolu). Devir Bizmo.ID token'ına dayanır.
3. **Atlas'ta yönetici hesabı**: devirde kişi Bizmo.ID girişindeki kurallarla eşlenir (`resolveAdminUser`,
   [BIZMO_ID.md](BIZMO_ID.md)). Hesabı yoksa, devir token'ındaki `bizmo-atlas` uygulama rolüyle (ör. `hr_manager`)
   ilk açılışta oluşturulur; eşleşen rol de yoksa çerçevede "oturum alınamadı" ekranı görünür.
4. **Bizmo.OS'tan Atlas API'sine iç ağ yolu**: çatı devir ucunu `http://bizmo-atlas-api:3001` adresinden
   (`bizmo-cloud-network`) çağırır. `/integ/` kenar vekilde internete kapalıdır (`infra/prod/nginx-atlas.conf`).
5. **Bizmo.ID'de token değişimi**: Bizmo.OS kullanıcının token'ını `bizmo-atlas` audience'ına çevirir (Keycloak
   standard token exchange). `bizmo-os` istemcisinin `bizmo-atlas`'a değişim yapabilmesi Bizmo.ID'de açık olmalıdır
   (diğer çerçeve uygulamalarıyla aynı ayar). Değilse çatı günlüğünde "oturum devri: token değişimi başarısız" görünür.

## Oturum: Bizmo.ID imzalı devir

Çatı `os.bizmo.works`, Atlas `atlas.bizmo.work`: **farklı sitedir**. Atlas'ın `SameSite=Strict` refresh çerezi ve
`SameSite=Lax` Bizmo.ID bağlama çerezi (`ph_sso_bind`) çerçevede gönderilmez. Bu yüzden çerçevedeki panel oturumu
çerezle değil, çatının devriyle kurar (Bizmo.OS `API-Guide.md` §2.4; Loop, Time, Todo, HelpDesk'teki sözleşme):

1. Panel çerçevede açılınca (`apps/web/src/lib/os-frame.ts`) üst pencerenin kökenini `OS_ORIGINS` ile doğrular,
   rastgele bir `nonce` üretir ve çatıya `auth.handoff.request { nonce }` gönderir.
2. Bizmo.OS BFF kullanıcının erişimini denetler, token'ını `bizmo-atlas` audience'ına çevirir ve
   `POST http://bizmo-atlas-api:3001/integ/v1/session-handoffs { nonce, topOrigin }` çağırır.
3. Atlas (`server/src/modules/os-frame`) token'ı doğrular: Bizmo.ID imzası, issuer, `aud` = `bizmo-atlas`,
   `azp` = `bizmo-os` (`OS_HANDOFF_CLIENTS`), `bizmo-atlas` › `access` rolü, `topOrigin` ∈ `OS_ORIGINS`. Kişiyi Atlas
   hesabıyla eşler ve tek kullanımlık, 60 sn'lik bir kod döner. Kod `SsoLoginFlow` tablosunda yalnız SHA-256 özetiyle
   durur; bağlama değeri `nonce`'tur.
4. Çatı kodu yalnız çerçevenin kökenine iletir (`auth.handoff`). Panel kodu `nonce` ile kendi kökeninde bozdurur:
   `POST /api/auth/handoff/redeem` → access ve refresh token **yanıt gövdesinde**. Çerez yazılmaz.
5. Refresh token yalnız çerçevenin belleğinde tutulur (localStorage'a yazılmaz) ve `/api/auth/refresh`'e gövdede
   gönderilir. Yenileme başarısız olursa panel giriş sayfasına gitmez, devri yeniden ister. Sayfa yenilenince devir
   tekrarlanır.

Çerçevede şifre formu ve Bizmo.ID yönlendirmesi yoktur. Devir başarısızsa panel "Tekrar dene / Yeni sekmede aç"
ekranı gösterir; çatının kilidi açılınca (`session.unlocked`) kendiliğinden yeniden dener. Çıkış çatıdan yapılır
(panelin "Çıkış yap" menüsü çerçevede gizlidir); çatı `auth.logout` gönderince panel oturumu bellekten silinir.

Çerez ayarları bilerek değiştirilmedi: `SameSite=None` refresh çerezini her siteden gelen isteğe açardı.

## Bilinen sınırlar

- Köprü yalnız `ready`, `nav.changed`, `nav.go`, `auth.handoff.request`, `session.unlocked`, `auth.logout` konuşur.
  Tema, dil ve başlık çatıdan gelmez; Atlas kendi temasını kullanır.
- Yeni sekme karşılama sayfası (`newTab`) yok: çatının "Yeni sekmede aç"ı Atlas'ı kendi girişiyle açar.
- Demoda (`os.bizmo.dev`) Atlas'ın Bizmo.ID bağlantısı ve API'nin `OS_ORIGINS` ortamı yoksa devir kapalıdır.
