"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Compass, X } from "lucide-react";
import { cn } from "../lib/utils";
import { PortalModal } from "./PortalModal";

export interface TourStep {
  /** Vurgulanacak öğenin CSS seçicisi; bulunamazsa kart ortada gösterilir */
  target?: string;
  title: string;
  text: ReactNode;
  /** Adıma girince çalışır (ör. sihirbazı ilgili adıma getirir) */
  onEnter?: () => void;
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const GAP = 12;
const EDGE = 16;
const storageKey = (id: string) => `bizmo-tour:${id}`;

function wasSeen(id: string) {
  try {
    return localStorage.getItem(storageKey(id)) !== null;
  } catch {
    return true; // Depolama kapalıysa her açılışta kendiliğinden başlamasın
  }
}

function markSeen(id: string) {
  try {
    localStorage.setItem(storageKey(id), "1");
  } catch {
    /* depolama kapalı: tur düğmeden açılmaya devam eder */
  }
}

/**
 * Canlı tanıtım turu: gerçek ekrandaki öğeleri sırayla vurgular. İlk ziyarette
 * kendiliğinden başlar, sonra düğmeden yeniden açılır. Esc kapatır, ok tuşları gezdirir.
 */
export function Tour({
  id,
  steps,
  label = "Nasıl kullanılır?",
  onClose,
  className,
}: {
  /** "Görüldü" bilgisinin anahtarı; tur içeriği değişince yenileyin */
  id: string;
  steps: TourStep[];
  label?: string;
  onClose?: () => void;
  className?: string;
}) {
  const [index, setIndex] = useState<number | null>(null);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (wasSeen(id)) return;
    const t = window.setTimeout(() => setIndex((i) => i ?? 0), 700);
    return () => window.clearTimeout(t);
  }, [id]);

  const close = () => {
    markSeen(id);
    setIndex(null);
    onClose?.();
    opener.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        ref={opener}
        type="button"
        className={cn("bz-btn bz-btn--ghost bz-btn--sm", className)}
        onClick={() => setIndex(0)}
      >
        <Compass />
        {label}
      </button>
      {index !== null && steps[index] && (
        <TourOverlay step={steps[index]!} index={index} count={steps.length} onGo={setIndex} onClose={close} />
      )}
    </>
  );
}

function TourOverlay({
  step,
  index,
  count,
  onGo,
  onClose,
}: {
  step: TourStep;
  index: number;
  count: number;
  onGo: (index: number) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const textId = useId();
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(null);
  const last = index === count - 1;

  const stepRef = useRef(step);
  stepRef.current = step;
  const go = useCallback(
    (to: number) => {
      if (to >= count) onClose();
      else if (to >= 0) onGo(to);
    },
    [count, onClose, onGo],
  );
  const goRef = useRef({ go, onClose, index });
  goRef.current = { go, onClose, index };

  // Hedefi her karede izler: sihirbaz adımı, kaydırma ve boyut değişimi yakalanır
  useEffect(() => {
    stepRef.current.onEnter?.();
    next.current?.focus({ preventScroll: true });
    let frame = 0;
    let scrolled = false;
    let lastKey = "";
    const tick = () => {
      const selector = stepRef.current.target;
      const el = selector ? document.querySelector<HTMLElement>(selector) : null;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const ch = card.current?.offsetHeight ?? 0;
      const cw = card.current?.offsetWidth ?? 0;
      let b: Box | null = null;
      if (el) {
        if (!scrolled) {
          scrolled = true;
          el.scrollIntoView({ block: el.offsetHeight > vh * 0.5 ? "start" : "center" });
        }
        const r = el.getBoundingClientRect();
        b = { top: r.top - 6, left: r.left - 6, width: r.width + 12, height: r.height + 12 };
      }
      const below = b ? b.top + b.height + GAP : 0;
      const above = b ? b.top - GAP - ch : 0;
      const top = !b
        ? (vh - ch) / 2
        : below + ch + EDGE <= vh
          ? below
          : above >= EDGE
            ? above
            : vh - ch - EDGE;
      const left = b ? Math.max(EDGE, Math.min(b.left, vw - cw - EDGE)) : (vw - cw) / 2;
      const key = JSON.stringify([b, top, left]);
      if (key !== lastKey) {
        lastKey = key;
        setBox(b);
        setCardPos({ top, left });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = goRef.current;
      if (e.key === "Escape") s.onClose();
      else if (e.key === "ArrowRight") s.go(s.index + 1);
      else if (e.key === "ArrowLeft") s.go(s.index - 1);
      else if (e.key === "Tab" && card.current) {
        // Odak kartın içinde kalır
        const items = [...card.current.querySelectorAll<HTMLElement>("button")];
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <PortalModal>
      {/* Tur sürerken alttaki sayfaya tıklanmaz; karartmayı vurgu kutusunun gölgesi yapar */}
      <div className="fixed inset-0 z-[250]" style={box ? undefined : { background: "var(--bz-scrim)" }} />
      {box && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-[250] rounded-2xl ring-2 ring-[var(--bz-accent)]"
          style={{ ...box, boxShadow: "0 0 0 2px var(--bz-accent), 0 0 0 200vmax var(--bz-scrim)" }}
        />
      )}
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        className="fixed z-[251] w-[min(360px,calc(100vw-32px))] rounded-2xl border border-glass-border bg-[var(--bz-surface-raised)] p-4 shadow-3"
        style={{ top: cardPos?.top ?? 0, left: cardPos?.left ?? 0, visibility: cardPos ? "visible" : "hidden" }}
      >
        <div className="flex items-start justify-between gap-3">
          <div aria-live="polite" className="min-w-0">
            <p id={titleId} className="font-display text-[16px] font-bold leading-snug text-foreground">
              {step.title}
            </p>
            <p id={textId} className="mt-1 text-[13.5px] leading-relaxed text-fg2">
              {step.text}
            </p>
          </div>
          <button type="button" className="bz-icon-btn bz-icon-btn--sm -mr-1 -mt-1" aria-label="Turu kapat" title="Turu kapat" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <span className="mr-auto text-xs tabular-nums text-fg3">
            {index + 1} / {count}
          </span>
          {index > 0 && (
            <button type="button" className="bz-btn bz-btn--sm" onClick={() => go(index - 1)}>
              <ArrowLeft />
              Geri
            </button>
          )}
          <button ref={next} type="button" className="bz-btn bz-btn--primary bz-btn--sm" onClick={() => go(index + 1)}>
            {last ? "Bitir" : "İleri"}
            {!last && <ArrowRight />}
          </button>
        </div>
      </div>
    </PortalModal>
  );
}
