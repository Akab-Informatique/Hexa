import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { setLanguage } from "../i18n";

export function Modal({ title, onClose, children, wide, xl }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; xl?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  // Portal to <body>: a dialog opened from inside another one (glass + backdrop-filter makes a fixed child relative to its parent) stays full-screen, stacked above it and above the timer bar.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgb(0 0 0 / 0.55)", backdropFilter: "blur(4px)" }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`glass solid w-full ${xl ? "max-w-4xl" : wide ? "max-w-3xl" : "max-w-lg"} max-h-[90vh] overflow-auto p-6 max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button className="btn !p-1.5" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mb-4 block">
      <span className="label">{label}</span>
      {children}
    </label>
  );
}

export function LanguageToggle({ onChange }: { onChange?: (l: "fr" | "en") => void }) {
  const { i18n } = useTranslation();
  const pick = (l: "fr" | "en") => { setLanguage(l); onChange?.(l); };
  return (
    <div className="glass-flat inline-flex p-0.5 text-xs" role="group" aria-label="Language">
      {(["fr", "en"] as const).map((l) => (
        <button key={l} onClick={() => pick(l)} aria-pressed={i18n.language === l}
          className="rounded-[9px] px-2.5 py-1 font-medium uppercase transition"
          style={i18n.language === l ? { background: "linear-gradient(135deg, var(--brand-fill), var(--brand-2-fill))", color: "#fff" } : { color: "var(--muted)" }}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function BrandMark({ name, logoUrl, size = 36 }: { name: string; logoUrl?: string; size?: number }) {
  return logoUrl ? (
    <img src={logoUrl} alt={name} style={{ height: size * 1.5, maxWidth: size * 5 }} className="object-contain" />
  ) : (
    <div className="grid place-items-center rounded-xl font-bold text-white" style={{ width: size, height: size, background: "linear-gradient(135deg, var(--brand-fill), var(--brand-2-fill))", boxShadow: "0 8px 24px -8px var(--glow)" }}>
      {name.slice(0, 1).toUpperCase()}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
