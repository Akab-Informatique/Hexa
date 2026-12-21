import { createHash } from "node:crypto";
import { getSetting, setSetting } from "../db.ts";

// Square icons made from the firm's logo: 16 and 32 (tab), 180 (iPhone home screen), 512 (install / large). Built when the logo is uploaded, and
// once on first request when a logo exists without icons (the logo already in production). If the image library cannot load,
// nothing is made and the app keeps showing the logo as before.
export interface StoredIcon { v: string; b64: string }
export interface IconSet { i16: StoredIcon; i32: StoredIcon; i180: StoredIcon; i512: StoredIcon }
export const logoVersion = (b64: string) => createHash("sha1").update(b64).digest("hex").slice(0, 12);

type SharpFn = (input: Buffer, opts?: { density?: number }) => {
  resize: (w: number, h: number, o: { fit: "contain"; background: { r: number; g: number; b: number; alpha: number } }) => { flatten: (o: { background: string }) => { png: () => { toBuffer: () => Promise<Buffer> } }; png: () => { toBuffer: () => Promise<Buffer> } };
};
let sharpCache: Promise<SharpFn | null> | undefined;
const loadSharp = () => (sharpCache ??= import("sharp").then((m) => m.default as unknown as SharpFn).catch((e) => { console.warn("[branding] image library unavailable, tab icons fall back to the logo:", (e as Error).message); return null; }));

export const ICON_SIZES = [16, 32, 180, 512] as const;
export type IconSize = (typeof ICON_SIZES)[number];

/** Logo contained and centered: 16, 32 and 512 on a transparent background, the 180 icon on white (iOS paints transparency black). */
export async function renderIcons(logo: Buffer): Promise<{ png16: Buffer; png32: Buffer; png180: Buffer; png512: Buffer } | null> {
  const sharp = await loadSharp();
  if (!sharp) return null;
  const clear = { r: 0, g: 0, b: 0, alpha: 0 }, white = { r: 255, g: 255, b: 255, alpha: 1 };
  const png16 = await sharp(logo, { density: 300 }).resize(16, 16, { fit: "contain", background: clear }).png().toBuffer();
  const png32 = await sharp(logo, { density: 300 }).resize(32, 32, { fit: "contain", background: clear }).png().toBuffer();
  const png512 = await sharp(logo, { density: 300 }).resize(512, 512, { fit: "contain", background: clear }).png().toBuffer();
  const png180 = await sharp(logo, { density: 300 }).resize(180, 180, { fit: "contain", background: white }).flatten({ background: "#ffffff" }).png().toBuffer();
  return { png16, png32, png180, png512 };
}

const inflight = new Map<string, Promise<IconSet | null>>();
const failed = new Set<string>();

/** The icons of the current logo (made and stored when missing or made from an older logo). Null when there is no logo or no image library. */
export function ensureIcons(): Promise<IconSet | null> {
  return (async () => {
    const logo = await getSetting<{ type: string; b64: string }>("branding_logo");
    if (!logo?.b64) return null;
    const v = logoVersion(logo.b64);
    const [i16, i32, i180, i512] = await Promise.all(ICON_SIZES.map((n) => getSetting<StoredIcon>(`branding_icon_${n}`)));
    if (i16?.v === v && i32?.v === v && i180?.v === v && i512?.v === v) return { i16, i32, i180, i512 };
    if (failed.has(v)) return null;
    let p = inflight.get(v);
    if (!p) {
      p = (async () => {
        try {
          const r = await renderIcons(Buffer.from(logo.b64, "base64"));
          if (!r) { failed.add(v); return null; }
          const mk = (b: Buffer): StoredIcon => ({ v, b64: b.toString("base64") });
          const set: IconSet = { i16: mk(r.png16), i32: mk(r.png32), i180: mk(r.png180), i512: mk(r.png512) };
          for (const n of ICON_SIZES) await setSetting(`branding_icon_${n}`, set[`i${n}` as const]);
          return set;
        } catch (e) { failed.add(v); console.warn("[branding] icon generation failed:", (e as Error).message); return null; }
        finally { inflight.delete(v); }
      })();
      inflight.set(v, p);
    }
    return p;
  })();
}

// Clean default icon (same mark as apps/web/public/favicon.svg) for when no logo is stored: the tab never ends up without an icon.
const DEFAULT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c3aed"/><stop offset="1" stop-color="#2563eb"/></linearGradient></defs><path d="M32 4 56 18v28L32 60 8 46V18z" fill="url(#g)"/></svg>';
let defaultCache: Promise<IconSet | null> | undefined;
/** The default icon set (built once in memory from the default mark). Null only when the image library is missing. */
export function defaultIcons(): Promise<IconSet | null> {
  return (defaultCache ??= renderIcons(Buffer.from(DEFAULT_SVG)).then((r) => {
    if (!r) { defaultCache = undefined; return null; }
    const mk = (b: Buffer): StoredIcon => ({ v: "default", b64: b.toString("base64") });
    return { i16: mk(r.png16), i32: mk(r.png32), i180: mk(r.png180), i512: mk(r.png512) };
  }).catch(() => { defaultCache = undefined; return null; }));
}

/** Logo icons when a logo is stored, else the default set. */
export async function iconsOrDefault(): Promise<IconSet | null> {
  return (await ensureIcons()) ?? (await defaultIcons());
}

export async function clearIcons(): Promise<void> {
  for (const n of ICON_SIZES) await setSetting(`branding_icon_${n}`, null);
}
