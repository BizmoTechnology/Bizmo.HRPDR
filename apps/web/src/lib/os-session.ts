import { setFrameReauth, setFrameRefreshToken } from "./api";
import { handoffFromOs, inOsFrame } from "./os-frame";
import { useAuthStore } from "@/store/auth.store";

/**
 * Bizmo.OS çerçevesindeki panel oturumu: devirle alınan yenileme token'ı yalnız bu çerçevenin belleğinde durur
 * (localStorage'a yazılmaz); sayfa yenilenince devir tekrarlanır. Yenileme başarısız olursa api.ts giriş sayfasına
 * gitmek yerine buradan yeniden devir ister (çerçevede Bizmo.ID'ye gidilmez, şifre sorulmaz).
 */
let pending: Promise<string | null> | null = null;

export function startFrameSession(): Promise<string | null> {
  if (!inOsFrame()) return Promise.resolve(null);
  if (pending) return pending;
  pending = handoffFromOs()
    .then((s) => {
      if (!s) return null;
      setFrameRefreshToken(s.refreshToken);
      useAuthStore.getState().setAuth(s.user, s.accessToken, "bizmo-id");
      return s.accessToken;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Çerçeve tanındıktan sonra bir kez çağrılır: api.ts yenileme hatasında devri yeniden dener */
export function enableFrameReauth() {
  setFrameReauth(startFrameSession);
}
