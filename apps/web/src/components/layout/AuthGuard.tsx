"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ExternalLink, Loader2, RotateCw } from "lucide-react";
import { useAuthStore } from "@/store/auth.store";
import { connectOs, onOs, osNavChanged } from "@/lib/os-frame";
import { enableFrameReauth, startFrameSession } from "@/lib/os-session";

interface AuthGuardProps {
  children: React.ReactNode;
}

/**
 * "none": Bizmo.OS çerçevesinde değil (normal giriş akışı) · "pending": çatıdan oturum devri bekleniyor ·
 * "ready": devralınan oturum açık · "failed": devir alınamadı (çerçevede giriş sayfasına gidilmez, şifre sorulmaz)
 */
type FrameState = "unknown" | "none" | "pending" | "ready" | "failed";

export function AuthGuard({ children }: AuthGuardProps) {
  const router = useRouter();
  const pathname = usePathname();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [frame, setFrame] = useState<FrameState>("unknown");

  const takeOver = useCallback(() => {
    setFrame("pending");
    void startFrameSession().then((token) => setFrame(token ? "ready" : "failed"));
  }, []);

  // Bizmo.OS çerçevesi: oturum her açılışta çatıdan devralınır (localStorage'daki eski işarete güvenilmez)
  useEffect(() => {
    if (!connectOs()) {
      setFrame("none");
      return;
    }
    enableFrameReauth();
    takeOver();
    const offs = [
      onOs("nav.go", (p) => {
        const path = p?.path;
        if (typeof path === "string" && path.startsWith("/") && !path.startsWith("//")) router.push(path);
      }),
      // Çatının kilidi açıldı: başarısız devir kendiliğinden yeniden denenir
      onOs("session.unlocked", () => {
        if (!useAuthStore.getState().isAuthenticated) takeOver();
      }),
      onOs("auth.logout", () => useAuthStore.getState().clearAuth()),
    ];
    return () => offs.forEach((off) => off());
  }, [router, takeOver]);

  // Çerçevede adres çubuğu çatıdadır: yol değişimi bildirilir
  useEffect(() => {
    if (frame === "ready") osNavChanged(pathname + window.location.search);
  }, [frame, pathname]);

  // Çerçevede oturum sonradan düşerse (yenileme ve yeniden devir başarısız) durum ekranı gösterilir
  useEffect(() => {
    if (frame === "ready" && !isAuthenticated) setFrame("failed");
  }, [frame, isAuthenticated]);

  useEffect(() => {
    if (frame === "none" && !isAuthenticated) router.replace("/login");
  }, [frame, isAuthenticated, router]);

  if (frame === "failed") {
    return (
      <div className="flex h-screen w-full items-center justify-center p-6">
        <div className="max-w-sm space-y-4 text-center">
          <p className="text-sm text-muted-foreground">
            Atlas oturumu Bizmo.OS&apos;tan alınamadı. Atlas erişiminiz olduğundan emin olun ya da yeniden deneyin.
          </p>
          <div className="flex justify-center gap-2">
            <button type="button" className="bz-btn bz-btn--primary" onClick={takeOver}>
              <RotateCw className="h-4 w-4" /> Tekrar dene
            </button>
            <a className="bz-btn bz-btn--soft" href={pathname} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-4 w-4" /> Yeni sekmede aç
            </a>
          </div>
        </div>
      </div>
    );
  }

  if (frame === "unknown" || frame === "pending" || !isAuthenticated) {
    return (
      <div className="flex h-screen w-full items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return <>{children}</>;
}
