import { createHash } from "node:crypto";
import { getSetting, setSetting } from "../db.ts";

// Square tab icons made from the firm's logo: 32x32 (tab) and 180x180 (iPhone home screen). Built when the logo is uploaded, and
// once on first request when a logo exists without icons (the logo already in production). If the image library cannot load,
// nothing is made and the app keeps showing the logo as before.
export interface StoredIcon { v: string; b64: string }
export const logoVersion = (b64: string) => createHash("sha1").update(b64).digest("hex").slice(0, 12);

type SharpFn = (input: Buffer, opts?: { density?: number }) => {
  resize: (w: number, h: number, o: { fit: "contain"; background: { r: number; g: number; b: number; alpha: number } }) => { flatten: (o: { background: string }) => { png: () => { toBuffer: () => Promise<Buffer> } }; png: () => { toBuffer: () => Promise<Buffer> } };
};
let sharpCache: Promise<SharpFn | null> | undefined;
const loadSharp = () => (sharpCache ??= import("sharp").then((m) => m.default as unknown as SharpFn).catch((e) => { console.warn("[branding] image library unavailable, tab icons fall back to the logo:", (e as Error).message); return null; }));

/** Logo contained and centered: the 32 icon on a transparent background, the 180 icon on white (iOS paints transparency black). */
export async function renderIcons(logo: Buffer): Promise<{ png32: Buffer; png180: Buffer } | null> {
  const sharp = await loadSharp();
  if (!sharp) return null;
  const clear = { r: 0, g: 0, b: 0, alpha: 0 }, white = { r: 255, g: 255, b: 255, alpha: 1 };
  const png32 = await sharp(logo, { density: 300 }).resize(32, 32, { fit: "contain", background: clear }).png().toBuffer();
  const png180 = await sharp(logo, { density: 300 }).resize(180, 180, { fit: "contain", background: white }).flatten({ background: "#ffffff" }).png().toBuffer();
  return { png32, png180 };
}

const inflight = new Map<string, Promise<{ i32: StoredIcon; i180: StoredIcon } | null>>();
const failed = new Set<string>();

/** The icons of the current logo (made and stored when missing or made from an older logo). Null when there is no logo or no image library. */
export function ensureIcons(): Promise<{ i32: StoredIcon; i180: StoredIcon } | null> {
  return (async () => {
    const logo = await getSetting<{ type: string; b64: string }>("branding_logo");
    if (!logo?.b64) return null;
    const v = logoVersion(logo.b64);
    const [i32, i180] = await Promise.all([getSetting<StoredIcon>("branding_icon_32"), getSetting<StoredIcon>("branding_icon_180")]);
    if (i32?.v === v && i180?.v === v) return { i32, i180 };
    if (failed.has(v)) return null;
    let p = inflight.get(v);
    if (!p) {
      p = (async () => {
        try {
          const r = await renderIcons(Buffer.from(logo.b64, "base64"));
          if (!r) { failed.add(v); return null; }
          const a = { v, b64: r.png32.toString("base64") }, b = { v, b64: r.png180.toString("base64") };
          await setSetting("branding_icon_32", a);
          await setSetting("branding_icon_180", b);
          return { i32: a, i180: b };
        } catch (e) { failed.add(v); console.warn("[branding] icon generation failed:", (e as Error).message); return null; }
        finally { inflight.delete(v); }
      })();
      inflight.set(v, p);
    }
    return p;
  })();
}

export async function clearIcons(): Promise<void> {
  await setSetting("branding_icon_32", null);
  await setSetting("branding_icon_180", null);
}
