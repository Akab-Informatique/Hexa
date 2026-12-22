/** Colour math for tenant brand colours: readable fills (under white text) and readable text (on the dark canvas). */
type Rgb = [number, number, number];

/** The surface brand-coloured text is read on. */
export const DARK_SURFACE = "#1e1418";

export function parseHex(color: string): Rgb | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((color ?? "").trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}
const hex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast ratio of two hex colours (1 when either is invalid). */
export function contrast(a: string, b: string): number {
  const x = parseHex(a), y = parseHex(b);
  if (!x || !y) return 1;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** Mixes `color` towards black or white, one small step at a time, until it reaches `min` against `against`. Same hue. */
function shift(color: string, towards: 0 | 255, against: string, min: number, fallback: string): string {
  const c = parseHex(color) ?? parseHex(fallback)!;
  for (let i = 0; i <= 200; i++) {
    const out = hex(c.map((v) => Math.round(v + (towards - v) * (i / 200))) as Rgb);
    if (contrast(out, against) >= min) return out;
  }
  return towards ? "#ffffff" : "#000000";
}
/** The brand colour, darkened only as much as white text on it needs. */
export const brandFill = (color: string, fallback = "#7c3aed") => shift(color, 0, "#ffffff", 4.6, fallback);
/** The brand colour, lightened only as much as it needs to be read as text on the dark canvas. */
export const brandText = (color: string, fallback = "#7c3aed") => shift(color, 255, DARK_SURFACE, 5, fallback);
