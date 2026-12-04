/**
 * Bizmo.OS çerçevesi (docs/BIZMO_OS.md): OS_ORIGINS virgülle ayrılmış çatı kökenleridir
 * (ör. https://os.bizmo.works,https://os.bizmo.work). Doluysa yönetim paneli yalnız kendisinin ve bu kökenlerin
 * çerçevesinde açılır; boşsa hiçbir yerde gömülemez. Next.js başlıkları derleme anında yazar: değer `next build`
 * sırasında ortamda olmalı, değişince yeniden derlenir. Geçersiz değer derlemeyi durdurur (sessizce kapanmaz).
 */
function parseOsOrigins(raw) {
  const origins = [];
  for (const item of (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    let url;
    try {
      url = new URL(item);
    } catch {
      throw new Error(`OS_ORIGINS geçersiz köken: ${item}`);
    }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.origin !== item.replace(/\/$/, "") || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) {
      throw new Error(`OS_ORIGINS yalnız https kökeni içerebilir (yol, sorgu, joker yok): ${item}`);
    }
    origins.push(url.origin);
  }
  return [...new Set(origins)];
}

const osOrigins = parseOsOrigins(process.env.OS_ORIGINS);

/**
 * Güvenlik başlıkları: başka sitede iframe ile gömülme (clickjacking), MIME
 * tahmini ve sıfırlama token'ını taşıyan URL'nin Referer ile sızması engellenir.
 * Gömülmeye yalnız Bizmo.OS çatısı (OS_ORIGINS) izinlidir; o zaman X-Frame-Options gönderilmez
 * (köken listesi taşıyamaz; DENY frame-ancestors ile çelişirdi).
 * Tam CSP (inline tema betiği için nonce gerektirir) ayrı iş olarak bırakıldı.
 */
const frameAncestors = osOrigins.length ? `'self' ${osOrigins.join(" ")}` : "'none'";
const securityHeaders = [
  ...(osOrigins.length ? [] : [{ key: "X-Frame-Options", value: "DENY" }]),
  { key: "Content-Security-Policy", value: `frame-ancestors ${frameAncestors}; base-uri 'self'; object-src 'none'` },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
    : []),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  // Çerçeve köprüsü (src/lib/os-frame.ts) mesajları yalnız bu kökenlerle alıp verir; frame-ancestors ile aynı liste
  env: { NEXT_PUBLIC_OS_ORIGINS: osOrigins.join(",") },
  // next/image kullanılmıyor: görsel optimizasyon uç noktası (bilinen DoS/RCE açıkları) kapalı
  images: { unoptimized: true },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  transpilePackages: ["@ph/ui", "@ph/shared"],
  experimental: {
    optimizePackageImports: [
      "lucide-react",
      "@radix-ui/react-icons",
      "framer-motion",
    ],
  },
};

export default nextConfig;
