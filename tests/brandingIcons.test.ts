import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { ICON_SIZES, logoVersion, renderIcons } from "../apps/instance/src/lib/brandingIcons.ts";

describe("brandingIcons", () => {
  it("builds 16, 32, 180 and 512 square PNG icons from a logo", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="#c00"/></svg>');
    const r = await renderIcons(svg);
    expect(r).not.toBeNull();
    expect([...ICON_SIZES]).toEqual([16, 32, 180, 512]);
    for (const [buf, n] of [[r!.png16, 16], [r!.png32, 32], [r!.png180, 180], [r!.png512, 512]] as const) {
      const m = await sharp(buf).metadata();
      expect([m.format, m.width, m.height]).toEqual(["png", n, n]);
    }
  });
  it("the version changes with the logo (cache-busting key)", () => {
    expect(logoVersion("AAAA")).toBe(logoVersion("AAAA"));
    expect(logoVersion("AAAA")).not.toBe(logoVersion("BBBB"));
  });
});
