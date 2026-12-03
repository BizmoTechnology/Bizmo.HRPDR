import type { CSSProperties } from "react";
import { cn } from "../../lib/utils";

/**
 * Bizmo.Atlas logosu: "A" harfi ve taşıdığı dünya. Zemin ve renkler Universal Theme uygulama
 * simgesinden gelir (DESIGN.md §6.3). Aynı çizim iki uygulamanın `app/icon.svg` dosyasındadır;
 * biri değişirse diğerleri de değişmeli.
 */
export function AppMark({ size, className }: { size?: "sm" | "lg"; className?: string }) {
  return (
    <span
      className={cn("bz-app-icon", size === "sm" && "bz-app-icon--sm", size === "lg" && "bz-app-icon--lg", className)}
      style={{ "--h": "var(--bz-green-600)" } as CSSProperties}
      aria-hidden="true"
    >
      <svg viewBox="0 0 64 64" fill="none" style={{ width: "72%", height: "72%" }}>
        <path
          d="M10.5 52.5 32 11.5l21.5 41"
          stroke="currentColor"
          strokeWidth="10.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle className="bz-node" cx="32" cy="49.5" r="8.25" />
      </svg>
    </span>
  );
}
