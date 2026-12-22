import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { isSafeIconUrl } from "@hexa/shared";
import { api } from "./api";
import { brandFill, brandText } from "./contrast";

export interface Branding {
  appName: string;
  logoUrl?: string;
  faviconUrl?: string;
  primaryColor: string;
  accentColor: string;
  supportEmail?: string;
}

const DEFAULT: Branding = { appName: "Hexa", primaryColor: "#7c3aed", accentColor: "#2563eb" };

/** The tenant's branding drives two CSS variables; the stylesheet derives every glow and tint from them. */
export function applyBranding(b: Branding) {
  const root = document.documentElement;
  root.style.setProperty("--brand", b.primaryColor);
  root.style.setProperty("--brand-2", b.accentColor);
  // Readable variants: fills that carry white text, and brand-coloured text on the dark canvas.
  root.style.setProperty("--brand-fill", brandFill(b.primaryColor, DEFAULT.primaryColor));
  root.style.setProperty("--brand-2-fill", brandFill(b.accentColor, DEFAULT.accentColor));
  root.style.setProperty("--brand-text", brandText(b.primaryColor, DEFAULT.primaryColor));
  root.style.setProperty("--brand-2-text", brandText(b.accentColor, DEFAULT.accentColor));
  document.title = b.appName;
  setTabIcon(b.faviconUrl, b.logoUrl);
}

/** The ?v= cache-buster of a branding URL, carried over to the generated icons so a new logo shows right away. */
const versionOf = (u?: string) => (u && /[?&]v=(\d{1,16})/.exec(u)?.[1]) || "";

/**
 * Tab icon: the firm's uploaded icon, else the square 32x32 icon the server builds from its logo, else the page's own default (/favicon.svg).
 * The iPhone home-screen icon (180x180) is built from the logo too. Only same-origin paths and https links are ever set.
 */
export function setTabIcon(favicon?: string, logo?: string) {
  const head = document.head;
  const safeFavicon = favicon && isSafeIconUrl(favicon) ? favicon : "";
  const safeLogo = logo && isSafeIconUrl(logo) ? logo : "";
  const v = versionOf(logo) || versionOf(favicon);
  const q = v ? `?v=${v}` : "";
  const icon = safeFavicon || (safeLogo ? `/api/branding/icon-32.png${q}` : "");
  const gen = (n: number) => (safeLogo ? `/api/branding/icon-${n}.png${q}` : "");
  const apple = safeLogo ? `/api/branding/apple-touch-icon.png${q}` : safeFavicon;
  head.querySelectorAll("link[data-brand-icon]").forEach((l) => l.remove());
  head.querySelectorAll('link[rel~="icon"]:not([data-brand-icon]), link[rel="apple-touch-icon"]:not([data-brand-icon])').forEach((l) => ((l as HTMLLinkElement).disabled = Boolean(icon || apple)));
  for (const [rel, href, sizes] of [["icon", gen(16), "16x16"], ["icon", icon, "32x32"], ["icon", gen(512), "512x512"], ["apple-touch-icon", apple, "180x180"]] as const) {
    if (!href) continue;
    const l = document.createElement("link");
    l.rel = rel; l.setAttribute("data-brand-icon", "1"); l.setAttribute("sizes", sizes); l.setAttribute("href", href);
    // A generated icon that is missing on the server (no logo stored) must not leave the tab without icon: fall back to the page's default.
    l.addEventListener("error", () => {
      head.querySelectorAll("link[data-brand-icon]").forEach((x) => x.remove());
      head.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]').forEach((x) => ((x as HTMLLinkElement).disabled = false));
    }, { once: true });
    head.appendChild(l);
  }
}

export function useBranding(): Branding {
  const q = useQuery({
    queryKey: ["config"],
    queryFn: () => api<{ branding: Branding; version: string }>("/api/config"),
    staleTime: 5 * 60_000,
  });
  const b = q.data?.branding ?? DEFAULT;
  useEffect(() => applyBranding(b), [b.primaryColor, b.accentColor, b.appName, b.faviconUrl, b.logoUrl]);
  return b;
}
