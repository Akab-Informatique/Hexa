import { describe, expect, it } from "vitest";
import { brandFill, brandText, contrast, DARK_SURFACE, parseHex } from "../apps/web/src/lib/contrast";

describe("brand contrast", () => {
  for (const color of ["#942e2d", "#c8a47e", "#ffffff", "#000000", "#7c3aed"]) {
    it(`keeps ${color} readable`, () => {
      expect(contrast(brandFill(color), "#ffffff")).toBeGreaterThanOrEqual(4.6);
      expect(contrast(brandText(color), DARK_SURFACE)).toBeGreaterThanOrEqual(5);
    });
  }
  it("leaves colours that are already fine untouched", () => {
    expect(brandFill("#942e2d")).toBe("#942e2d");
    expect(brandText("#c8a47e")).toBe("#c8a47e");
    expect(brandFill("#c8a47e")).not.toBe("#c8a47e");
  });
  it("handles short and invalid hex", () => {
    expect(parseHex("#fff")).toEqual([255, 255, 255]);
    expect(parseHex("red")).toBeNull();
    expect(brandFill("nope", "#000000")).toBe("#000000");
    expect(contrast(brandText(""), DARK_SURFACE)).toBeGreaterThanOrEqual(5);
  });
});
