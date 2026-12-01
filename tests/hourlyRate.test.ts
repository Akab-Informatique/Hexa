import { describe, expect, it } from "vitest";
import { pickHourlyRate, validRate } from "../apps/instance/src/lib/hourlyRate.ts";

describe("hourly rate precedence", () => {
  it("firm default is 75 when nothing is set", () => expect(pickHourlyRate({})).toEqual({ rate: 75, source: "default" }));
  it("firm setting replaces the built-in default", () => expect(pickHourlyRate({ firm: 80 })).toEqual({ rate: 80, source: "default" }));
  it("client rate beats the firm default", () => expect(pickHourlyRate({ client: 90, firm: 80 })).toEqual({ rate: 90, source: "client" }));
  it("contract rate beats the client rate, and 0 (hours included) counts", () => {
    expect(pickHourlyRate({ contract: 120, client: 90 })).toEqual({ rate: 120, source: "contract" });
    expect(pickHourlyRate({ contract: 0, client: 90 })).toEqual({ rate: 0, source: "contract" });
  });
  it("a client rate of 0 is a real rate", () => expect(pickHourlyRate({ client: 0 }).rate).toBe(0));
  it("validates 0 to 1000 with two decimals", () => {
    expect(validRate(75)).toBe(true); expect(validRate(0)).toBe(true); expect(validRate(1000)).toBe(true); expect(validRate(87.5)).toBe(true); expect(validRate(87.55)).toBe(true);
    expect(validRate(-1)).toBe(false); expect(validRate(1000.01)).toBe(false); expect(validRate(10.123)).toBe(false); expect(validRate(NaN)).toBe(false);
  });
});
