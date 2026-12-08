import { describe, expect, it } from "vitest";
import { randomBytes, scryptSync } from "node:crypto";
import { hashPassword, needsRehash, verifyPassword } from "../apps/instance/src/auth/crypto.ts";

describe("password hashing", () => {
  it("writes the cost into the hash and verifies it", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h.startsWith("scrypt2$65536$8$1$")).toBe(true);
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("wrong horse battery", h)).toBe(false);
    expect(needsRehash(h)).toBe(false);
  });

  it("still verifies the old format and asks for it to be upgraded", async () => {
    const salt = randomBytes(16);
    const legacy = `scrypt$${salt.toString("base64")}$${scryptSync("old password 123", salt, 32, { N: 16384, r: 8, p: 1 }).toString("base64")}`;
    expect(await verifyPassword("old password 123", legacy)).toBe(true);
    expect(await verifyPassword("other password 1", legacy)).toBe(false);
    expect(needsRehash(legacy)).toBe(true);
  });

  it("refuses damaged or absurd parameters instead of burning memory", async () => {
    expect(await verifyPassword("x", "scrypt2$1073741824$8$1$AAAA$AAAA")).toBe(false);
    expect(await verifyPassword("x", "scrypt2$65537$8$1$AAAA$AAAA")).toBe(false);
    expect(await verifyPassword("x", "bcrypt$a$b")).toBe(false);
    expect(await verifyPassword("x", "")).toBe(false);
  });
});
