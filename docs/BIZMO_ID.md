# Bizmo.ID ile Giriş

Bizmo.Atlas, şirketin ortak kimlik sistemi **Bizmo.ID**'ye (Keycloak 26, OIDC) bağlanabilir.
Genel sözleşme: `bizmo.identity/docs/INTEGRATION_GUIDE.md`; referans uygulama bizmo.mail.

Bizmo.ID yerel girişi kaldırmaz. Kullanıcı Bizmo.ID'de doğrulanır (şifre, OTP, passkey Bizmo.ID'de yapılır),
Atlas kendi oturumunu (15 dk access token + httpOnly refresh çerezi) üretir. **Rol ve yetki Atlas'ta kalır**;
Bizmo.ID'deki rol yalnız ilk girişte hesap açılırken okunur (aşağıda "Kullanıcı eşleme").

## Modlar

| `AUTH_MODE` | Yönetim paneli girişi |
|---|---|
| `local` (varsayılan) | Yalnız e-posta/şifre. Bizmo.ID uçları kapalı. |
| `hybrid` | "Bizmo.ID ile giriş" düğmesi + e-posta/şifre. |
| `central` | Yalnız Bizmo.ID. Şifreli giriş yalnız `SUPER_ADMIN` içindir ("Yönetici girişi (acil durum)"). Rol, şifre doğrulandıktan **sonra** denetlenir. |

Mod `hybrid`/`central` iken zorunlu değerlerden biri eksikse API açılır, log'a eksikler yazılır, giriş ekranı
**"Bizmo.ID bağlı değil"** gösterir ve şifreli giriş herkese açık kalır (kimse dışarıda kalmaz). Bizmo.ID'ye
ulaşılamıyorsa düğme pasif olur ve "Bizmo.ID'ye şu anda ulaşılamıyor" yazar.

Personel portalında Bizmo.ID girişi `BIZMO_ID_PORTAL=true` ile ayrıca açılır; sicil + şifre (ve SMS) girişi her
zaman yanında kalır. Portal girişinde Bizmo.ID **her seferinde şifre sorar** (`prompt=login`, `max_age=0`):
ortak cihazda (kiosk) önceki kişinin Bizmo.ID oturumuyla girilemez. Portaldan çıkışta Bizmo.ID oturumu da kapanır.

## Yapılandırma (`server/.env`)

```env
AUTH_MODE=hybrid
BIZMO_ID_ISSUER=https://id.bizmo.work/realms/bizmo   # discovery'deki issuer ile birebir aynı
BIZMO_ID_CLIENT_ID=bizmo-atlas
BIZMO_ID_CLIENT_SECRET=...        # Bizmo.ID paneli → Uygulamalar → Sırları göster
BIZMO_ID_WEBHOOK_SECRET=whsec_... # aynı yerden
BIZMO_ID_SCIM_TOKEN=...           # rastgele üretin, panelde Veri ve SCIM'e de girin; boşsa SCIM kapalı
BIZMO_ID_ORG_SLUG=default         # Bizmo.ID kullanıcılarının bağlanacağı kurum (Organization.slug)
BIZMO_ID_PORTAL=false
API_PUBLIC_URL=https://atlas-api.example   # callback bu adresle kurulur
APP_URL=https://atlas.example
PORTAL_URL=https://portal.atlas.example
```

Sırlar yalnız `server/.env`'de durur (git'e girmez); hiçbir uç ve log sır yazmaz. `BIZMO_ID_ALLOW_HTTP=true`
yalnız yerel http Keycloak içindir, `NODE_ENV=production`'da yapılandırma hatası sayılır.

## Bizmo.ID paneline kayıt

Panel → **Uygulamalar → Uygulama ekle**:

| Alan | Değer |
|---|---|
| Client ID | `bizmo-atlas` |
| Uygulama adresi | `APP_URL` |
| Callback | `API_PUBLIC_URL/api/auth/bizmo-id/callback` |
| Webhook | `API_PUBLIC_URL/api/auth/bizmo-id/webhook` |
| Back-channel logout | `API_PUBLIC_URL/api/auth/bizmo-id/backchannel-logout` |
| Valid post logout redirect URIs | Panel uygulama adresinden `APP_URL` kökü + `/*` olarak kendisi yazar (`APP_URL/login`'i kapsar). Portal açılırsa `PORTAL_URL/login` Keycloak'ta ayrıca eklenir. |
| Veri kapsamları | `profile`, `email`; portal sicil eşlemesi için `bizmo.org`. `bizmo.groups` **açılmamalı** (Groups desteklenmez). |
| SCIM | Taban adres `API_PUBLIC_URL/scim/v2`, Bearer token = `BIZMO_ID_SCIM_TOKEN` |

Erişim: kişiye veya gruba `bizmo-atlas` istemcisinin `access` rolü verilir. Erişimi olmayan kişi Bizmo.ID'de
durdurulur; Atlas ayrıca `resource_access.bizmo-atlas.roles` içinde `access`'i denetler.

## Ortamlar

Atlas tek alan adında yayınlanır (diğer Bizmo uygulamaları gibi): ters vekil `/` → web (3000),
`/api` ve `/scim` → API (3001). Bu yüzden `API_PUBLIC_URL` = `APP_URL`. Portal ayrı alan adındadır.

| | Üretim | Demo |
|---|---|---|
| Bizmo.ID (`BIZMO_ID_ISSUER`) | `https://id.bizmo.work/realms/bizmo` | `https://id.bizmo.dev/realms/bizmo` |
| `APP_URL`, `API_PUBLIC_URL`, `NEXT_PUBLIC_API_URL` | `https://atlas.bizmo.work` | `https://atlas.bizmo.dev` |
| `PORTAL_URL` | `https://atlas-portal.bizmo.work` | `https://atlas-portal.bizmo.dev` |
| Callback | `https://atlas.bizmo.work/api/auth/bizmo-id/callback` | `https://atlas.bizmo.dev/api/auth/bizmo-id/callback` |
| Webhook | DNS kaydı açılınca eklenir (Bizmo.ID çözülemeyen adresi kabul etmez) | `https://atlas.bizmo.dev/api/auth/bizmo-id/webhook` |
| Back-channel logout | `https://atlas.bizmo.work/api/auth/bizmo-id/backchannel-logout` | `https://atlas.bizmo.dev/api/auth/bizmo-id/backchannel-logout` |

Her iki ortamda sunucu `server/.env`:

```env
AUTH_MODE=hybrid          # yerel giriş açık kalır; central'a erişim açılmadan geçilmez
BIZMO_ID_PORTAL=false
BIZMO_ID_CLIENT_ID=bizmo-atlas
BIZMO_ID_CLIENT_SECRET=   # yayın sırasında o ortamın panelinden (Sırları göster) doğrudan bu dosyaya
BIZMO_ID_WEBHOOK_SECRET=  # aynı yerden
CORS_ORIGINS=<APP_URL>,<PORTAL_URL>
TRUST_PROXY=1             # ters vekil arkasında (gerçek istemci IP'si ve https)
```

Sırlar panelde durur ve istendiğinde yeniden gösterilir; yayından önce bir yere kopyalanmaz.

### Erişim ve roller

`bizmo-atlas` kimseye açık olmadan kaydedildi (üretimde kayıtlı, sırlar sunucuda; demoda kayıt bekliyor). Atlas'a
yalnız Bizmo.ID'de `bizmo-atlas` istemcisinin `access` rolü olan girer; Bizmo.OS de Atlas'ı yalnız onlara gösterir.
Uygulama panelde **etkin** bırakılır: pasife almak Keycloak client'ını tümden kapatır.

Atlas hesabı (rolüyle) iki yoldan biriyle olur:

| Yol | Nasıl |
|---|---|
| Bizmo.ID rolü (önerilen) | Kişiye Bizmo.ID'de `bizmo-atlas` istemcisinin `access` + Atlas rolü verilir. İlk girişte hesap o rolle açılır. |
| Atlas'ta elle | Kurumda aynı (doğrulanmış) e-postalı hesap varsa ona bağlanır; rolü Atlas'takidir. |

| Bizmo.ID istemci rolü | Atlas rolü |
|---|---|
| `super_admin` | `SUPER_ADMIN` |
| `admin` | `ADMIN` |
| `hr_manager` | `HR_MANAGER` |
| `analyst` | `ANALYST` |
| `viewer` | `VIEWER` |

Birden fazlası varsa en yetkilisi alınır. Yalnız `access` olan ve Atlas'ta hesabı bulunmayan kişi "Atlas'ta
hesabınız yok" ile durur. Rol yalnız hesap açılırken okunur; sonra Atlas'ta değişir (Bizmo.ID'deki rol değişikliği
var olan hesabı etkilemez).

**Bizmo.ID süper yöneticileri:** Panel → Süper yöneticiler → "Uygulama rolleri" bölümünde Bizmo.Atlas'ın rolü
`super_admin` yapılır. Bizmo.ID tüm süper yöneticilere `super_admin` + `access` rolünü dağıtır; ilk girişte
`SUPER_ADMIN` hesabı açılır. Rol boşken süper yöneticiler Atlas'a erişemez.

Diğer roller (`admin`, `hr_manager`, …) Panel → Yetki modeli → Roller ve matris'te `bizmo-atlas` için oluşturulup
kişiye verilir; `super_admin` süper yönetici ayarıyla kendiliğinden oluşur.

## Uçlar

| Uç | Açıklama |
|---|---|
| `GET /api/auth/mode` | `{ mode, localLogin, bizmoId: { enabled, configured, available, portal } }` — giriş ekranları okur |
| `GET /api/auth/bizmo-id/login?app=admin\|portal&returnTo=&rememberMe=` | State, nonce, PKCE (S256) üretir; Bizmo.ID'ye yönlendirir |
| `GET /api/auth/bizmo-id/callback` | Kod → token (client_secret_basic + code_verifier) → id_token doğrulama → eşleme → uygulamaya devir |
| `POST /api/auth/bizmo-id/exchange` | Devir kodu → Atlas oturumu (yönetici: refresh çerezi + access token; portal: token çifti) |
| `POST /api/auth/bizmo-id/logout` | Bizmo.ID çıkış adresi (`end_session_endpoint`, `id_token_hint` ile) |
| `POST /api/auth/bizmo-id/webhook` | HMAC imzalı Bizmo.ID olayları |
| `POST /api/auth/bizmo-id/backchannel-logout` | Keycloak `logout_token` → kişinin tüm Atlas oturumları kapanır |
| `/scim/v2/Users` | SCIM 2.0 (GET, POST, PUT, PATCH, DELETE; `attr eq "değer"` filtresi) |

## Güvenlik

- **PKCE S256 + state + nonce.** State, tarayıcı bağlama değeri ve devir kodu veritabanında yalnız SHA-256
  özetiyle (`SsoLoginFlow`) tutulur. State 10 dk, devir kodu 60 sn geçerli ve tek kullanımlıktır.
- **Tarayıcı bağlama.** Akış başlarken httpOnly `ph_sso_bind` çerezi (SameSite=Lax) verilir; callback ve devir
  yalnız aynı tarayıcıda tamamlanır (giriş CSRF'si, sızan callback adresi).
- **Token doğrulama.** id_token JWKS ile doğrulanır: yalnız asimetrik algoritmalar (discovery HS256 de listeler,
  kabul edilmez), `iss` = issuer, `aud` = client ID, çoklu aud'da `azp`, `nonce`, süre. Discovery'deki issuer
  yapılandırmayla birebir aynı, uç noktalar issuer ile aynı kökte olmalı. Callback'te `iss` parametresi gelirse
  (RFC 9207) issuer ile karşılaştırılır.
- **Açık yönlendirme yok.** `returnTo` yalnız uygulama içi mutlak yol olabilir; giriş sonrası adresler
  `APP_URL`/`PORTAL_URL`'den kurulur. Devir kodu adres parçasında (`#code=`) taşınır: sunucu loglarına ve
  Referer'a düşmez.
- **Çıkış.** `POST` + JSON (başka siteden tetiklenemez). id_token yalnız httpOnly, SameSite=Strict çerezde durur.
- Bizmo.ID ile girişte Atlas'ın kendi MFA'sı sorulmaz; `acr`/`amr` giriş log'una yazılır.

## Kullanıcı eşleme

**Yönetim paneli (`User`):**
1. `externalId = sub` olan kullanıcı varsa odur (pasif/silinmişse `ACCOUNT_DISABLED`; başka kurumdaysa `ACCOUNT_CONFLICT`).
2. Yoksa `BIZMO_ID_ORG_SLUG` kurumunda aynı e-posta; yalnız `email_verified === true` iken bağlanır
   (`externalId`, `externalProvider = "bizmo-id"`). Başka bir sub'a bağlı hesap devralınmaz.
3. Hesap yoksa: Bizmo.ID token'ında `bizmo-atlas` için Atlas rolü varsa (tablo yukarıda) e-posta doğrulanmışken
   hesap o rolle açılır ve sub'a bağlanır (yerel şifre rastgeledir, verilmez). Rol yoksa `NO_ACCOUNT`.

Her girişte bağlı hesabın adı (ve kurumda çakışmıyorsa e-postası) Bizmo.ID'deki değerle güncellenir.

**Personel portalı (`Personnel`):** `externalId` → yoksa `org.employee_number` (bizmo.org kapsamı) = sicil
ve/veya doğrulanmış e-posta. İkisi farklı personeli gösterirse reddedilir. Personelin İK verisi (ad, durum,
işten ayrılış) Bizmo.ID'den yazılmaz.

## Olaylar (webhook ve SCIM)

| Olay | Etki |
|---|---|
| `user.disabled`, `user.deleted`, `person.terminated` | Bağlı (ya da henüz bağlanmamış aynı e-postalı) yönetici hesabı pasiflenir, oturumları kapanır; bağlı personelin portal oturumları kapanır |
| `access.revoked` | Bağlı yönetici hesabı pasiflenir, oturumlar kapanır |
| `person.leave_started` | Hesap korunur, tüm oturumlar kapanır |
| `user.enabled`, `access.granted`, `person.leave_ended` | **Yalnız Bizmo.ID'nin pasiflediği** (`externalDisabledAt`) bağlı hesap yeniden açılır; Atlas'ta elle pasiflenen hesaba dokunulmaz, e-postayla eşleme yapılmaz |
| `user.updated` | Bağlı yöneticinin adı ve (çakışmıyorsa) e-postası güncellenir |
| `roles.changed`, `person.moved`, `group.*`, `orgunit.*`, `policy.*`, bilinmeyen tipler | 200 + `ignored` (rol Atlas'ta yönetilir) |

İmza: `X-Bizmo-Signature: sha256=hex(HMAC_SHA256(secret, "<timestamp>.<ham gövde>"))`, zaman damgası ±300 sn.
İmza hatası 401; işlenen ya da yok sayılan olay 200. İşleyiciler idempotenttir.

**SCIM:** Bizmo.ID'nin gönderdiği kişiler `BizmoIdIdentity` tablosunda tutulur (Atlas hesap açmaz). Kişi
kurumdaki aynı e-postalı yöneticiye ve aynı sicil/e-postalı personele bağlanır; `active: false` ve `DELETE`
bağlı yönetici hesabını pasifler ve oturumları kapatır, `active: true` Bizmo.ID'nin pasiflediği hesabı açar.

## Sınırlamalar ve sonraki adımlar

- Back-channel logout ve olaylar refresh token'ları siler; mevcut access token en çok 15 dk daha geçerlidir
  (her istekte hesabın etkin olduğu ayrıca denetlenir, pasiflenen hesap anında düşer).
- Oturum politikası (Bizmo.ID'den ekran kilidi / boşta kalma süresi, INTEGRATION_GUIDE §6.5) henüz uygulanmadı.
- Rol manifesti (`bizmo-roles.json`) ve `roles.changed` ile rol eşitleme (§6.6) yok: Bizmo.ID rolü yalnız ilk
  girişte hesap açarken okunur, sonra rol Atlas'ta yönetilir.
- Bizmo.ID'ye bağlı hesapta şifreli giriş (hybrid modda) açık kalır; hesabın yerel şifresi ayrı bir kimlik
  bilgisidir.

## Test

```bash
npm test -w server          # OIDC doğrulama, webhook imzası, SCIM, açık yönlendirme
```

Webhook'u Bizmo.ID paneli → Uygulamalar → Bizmo.Atlas → **Webhook testi** ile deneyin (API'nin Bizmo.ID
sunucusundan erişilebilir olması gerekir; localhost'a webhook gelmez).
