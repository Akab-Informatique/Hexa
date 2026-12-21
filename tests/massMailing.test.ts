import { describe, expect, test } from "vitest";
import sharp from "sharp";
import {
  batches, buildMassMail, lcapFooter, renderBodyHtml, renderBodyText, normalizeFilters, pickEmail, readUnsubscribe, selectRecipients, signUnsubscribe, sniffAttachment, unsubscribeHeaders,
  type Candidate,
} from "../apps/instance/src/lib/massMailCore.ts";
import { logoVersion, renderIcons } from "../apps/instance/src/lib/brandingIcons.ts";
import { isGatedPath } from "../apps/instance/src/licenseGate.ts";
import { ALL_PERMISSIONS, permissionsFor } from "../packages/shared/src/permissions.ts";
import { ERRORS } from "../packages/shared/src/errors.ts";

const cand = (o: Partial<Candidate> & { id: string }): Candidate => ({
  name: `Client ${o.id}`, status: "active", clientType: "business", classKey: null, optedOut: false, primaryEmail: null, billingEmail: null, email: `${o.id}@x.ca`, ...o,
});

describe("recipient selection", () => {
  test("address priority: primary contact, then billing email, then the client's own", () => {
    expect(pickEmail({ primaryEmail: "p@x.ca", billingEmail: "b@x.ca", email: "c@x.ca" })).toBe("p@x.ca");
    expect(pickEmail({ primaryEmail: "", billingEmail: "b@x.ca", email: "c@x.ca" })).toBe("b@x.ca");
    expect(pickEmail({ primaryEmail: "nope", billingEmail: "  ", email: "c@x.ca" })).toBe("c@x.ca");
    expect(pickEmail({ primaryEmail: null, billingEmail: "", email: "bad" })).toBeNull();
  });
  test("only active clients, opted-out and invalid ones are listed as excluded", () => {
    const s = selectRecipients([
      cand({ id: "a" }), cand({ id: "b", status: "inactive" }), cand({ id: "c", status: "prospect" }),
      cand({ id: "d", optedOut: true }), cand({ id: "e", email: "" }),
    ], {});
    expect(s.recipients.map((r) => r.clientId)).toEqual(["a"]);
    expect(s.excluded).toEqual([{ clientId: "d", name: "Client d", reason: "opted_out" }, { clientId: "e", name: "Client e", reason: "no_valid_email" }]);
  });
  test("the same address is used once", () => {
    const s = selectRecipients([cand({ id: "a", email: "same@x.ca" }), cand({ id: "b", email: "SAME@x.ca" })], {});
    expect(s.recipients).toHaveLength(1);
    expect(s.excluded[0]!.reason).toBe("duplicate_address");
  });
  test("filters: type, class and task type combine with AND, values of one kind with OR", () => {
    const all = [
      cand({ id: "a", clientType: "business", classKey: "gold", taskTypes: ["impot"] }),
      cand({ id: "b", clientType: "individual", classKey: "gold", taskTypes: ["impot"] }),
      cand({ id: "c", clientType: "business", classKey: "silver", taskTypes: ["standard"] }),
      cand({ id: "d", clientType: "business", classKey: null, taskTypes: [] }),
    ];
    const ids = (f: object) => selectRecipients(all, normalizeFilters(f)).recipients.map((r) => r.clientId);
    expect(ids({})).toEqual(["a", "b", "c", "d"]);
    expect(ids({ clientTypes: ["individual"] })).toEqual(["b"]);
    expect(ids({ classKeys: ["gold", "silver"] })).toEqual(["a", "b", "c"]);
    expect(ids({ taskTypes: ["impot"] })).toEqual(["a", "b"]);
    expect(ids({ clientTypes: ["business"], classKeys: ["gold"], taskTypes: ["impot"] })).toEqual(["a"]);
  });
  test("an opted-out client outside the filters is not reported as excluded", () => {
    const s = selectRecipients([cand({ id: "a", optedOut: true, clientType: "individual" })], { clientTypes: ["business"] });
    expect(s.excluded).toEqual([]);
  });
  test("filters from a request are cleaned", () => {
    expect(normalizeFilters({ clientTypes: ["business", "x" as never, "business"], classKeys: ["", "a"], taskTypes: ["IMPOT;", "impot"] })).toEqual({ clientTypes: ["business"], classKeys: ["a"], taskTypes: ["impot"] });
  });
});

describe("unsubscribe token", () => {
  const id = "0b9d6a2e-3c1f-4c55-9d44-1a2b3c4d5e6f";
  test("round trip, case of the id ignored", () => {
    const t = signUnsubscribe(id, "secret-1");
    expect(readUnsubscribe(t, "secret-1")).toBe(id);
    expect(readUnsubscribe(t.replace(id, id.toUpperCase()), "secret-1")).toBe(id);
  });
  test("tampered or foreign tokens are refused", () => {
    const t = signUnsubscribe(id, "secret-1");
    expect(readUnsubscribe(t, "secret-2")).toBeNull();
    expect(readUnsubscribe(t.slice(0, -2) + "xx", "secret-1")).toBeNull();
    expect(readUnsubscribe(signUnsubscribe(id, "secret-1").replace(id, "11111111-1111-4111-8111-111111111111"), "secret-1")).toBeNull();
    for (const bad of ["", ".", "abc", `${id}.`, `.${t.split(".")[1]}`, "not-a-uuid.sig"]) expect(readUnsubscribe(bad, "secret-1")).toBeNull();
  });
});

describe("message", () => {
  const footer = { firmName: "Comptabilité A Bezeau", firmAddress: "123, rue Principale\nQuébec (Québec) G1A 1A1", unsubscribeUrl: "https://app.test/desabonnement/tok" };
  test("LCAP footer: sender, address, reason and unsubscribe link, in French", () => {
    const f = lcapFooter(footer);
    expect(f.text).toContain("Comptabilité A Bezeau, 123, rue Principale, Québec (Québec) G1A 1A1");
    expect(f.text).toContain("Vous recevez ce courriel parce que vous êtes client de Comptabilité A Bezeau.");
    expect(f.text).toContain("https://app.test/desabonnement/tok");
    expect(f.html).toContain('href="https://app.test/desabonnement/tok"');
    expect(f.html).toContain("Se désabonner");
  });
  test("the body is escaped (plain text, never HTML) and the footer is appended", () => {
    const m = buildMassMail({ subject: "Bonjour", body: "<script>x</script>\nLigne 2" }, footer);
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).toContain("<br>");
    expect(m.text).toMatch(/Ligne 2\n\n--\n/);
  });
  test("one-click unsubscribe headers", () => {
    expect(unsubscribeHeaders("https://u")).toEqual({ "List-Unsubscribe": "<https://u>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  });
});

describe("message markup", () => {
  test("bold, links and paragraphs; raw HTML is escaped", () => {
    const h = renderBodyHtml("Bonjour **Marie**\nsuite\n\nVoir [notre site](https://ex.ca/a?x=1&y=2) <b>x</b>");
    expect(h).toContain("<strong>Marie</strong>");
    expect(h.match(/<p /g)).toHaveLength(2);
    expect(h).toContain("<br>");
    expect(h).toContain('<a href="https://ex.ca/a?x=1&amp;y=2"');
    expect(h).toContain("&lt;b&gt;");
    expect(h).not.toContain("<b>");
  });
  test("javascript: and other schemes never become links; quotes cannot break out of href", () => {
    expect(renderBodyHtml("[x](javascript:alert(1))")).not.toContain("<a ");
    expect(renderBodyHtml("[x](data:text/html,hi)")).not.toContain("<a ");
    expect(renderBodyHtml('[x](https://a.ca/"onmouseover="y)')).not.toMatch(/<a [^>]*" onmouseover/);
    expect(renderBodyHtml('[x](https://a.ca/"onmouseover="y)')).toContain("&quot;");
    expect(renderBodyHtml("[x](https://a.ca/p)")).toContain('href="https://a.ca/p"');
  });
  test("plain text version", () => { expect(renderBodyText("**Gras** et [lien](https://a.ca)")).toBe("Gras et lien (https://a.ca)"); });
});

describe("batching", () => {
  test("slices of 50, the last one shorter", () => {
    const b = batches(Array.from({ length: 120 }, (_, i) => i));
    expect(b.map((x) => x.length)).toEqual([50, 50, 20]);
    expect(b.flat()).toHaveLength(120);
    expect(batches([])).toEqual([]);
    expect(batches([1, 2, 3], 0)).toEqual([[1], [2], [3]]);
  });
});

describe("attachment sniffing", () => {
  test("magic bytes decide", () => {
    expect(sniffAttachment(Buffer.from("%PDF-1.7 ..."))?.ext).toBe("pdf");
    expect(sniffAttachment(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.ext).toBe("jpg");
    expect(sniffAttachment(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))?.ext).toBe("png");
    expect(sniffAttachment(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from("word/document.xml")]))?.ext).toBe("docx");
    expect(sniffAttachment(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from("xl/workbook.xml")]))?.ext).toBe("xlsx");
    expect(sniffAttachment(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from("other.txt")]))).toBeNull();
    expect(sniffAttachment(Buffer.from("MZ executable"))).toBeNull();
  });
});

describe("tab icons", () => {
  test("32x32 transparent and 180x180 opaque, logo kept whole and centered", async () => {
    const logo = await sharp({ create: { width: 120, height: 40, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } } }).png().toBuffer();
    const r = await renderIcons(logo);
    expect(r).not.toBeNull();
    const m32 = await sharp(r!.png32).metadata(), m180 = await sharp(r!.png180).metadata();
    expect([m32.width, m32.height, m32.format]).toEqual([32, 32, "png"]);
    expect([m180.width, m180.height, m180.format]).toEqual([180, 180, "png"]);
    const px32 = await sharp(r!.png32).ensureAlpha().raw().toBuffer();
    expect(px32[3]).toBe(0); // top-left corner: transparent (a wide logo leaves bars)
    const px180 = await sharp(r!.png180).raw().toBuffer({ resolveWithObject: true });
    expect(px180.info.channels).toBe(3); // no transparency on the home-screen icon
    expect([...px180.data.subarray(0, 3)]).toEqual([255, 255, 255]);
  });
  test("an SVG logo works too", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="#06c"/></svg>');
    const r = await renderIcons(svg);
    expect((await sharp(r!.png32).metadata()).width).toBe(32);
  });
  test("the version follows the logo", () => { expect(logoVersion("a")).not.toBe(logoVersion("b")); expect(logoVersion("a")).toBe(logoVersion("a")); });
  test("icon routes stay public while the license is suspended", () => {
    expect(isGatedPath("/api/branding/icon-32.png")).toBe(false);
    expect(isGatedPath("/api/branding/apple-touch-icon.png")).toBe(false);
  });
});

describe("access and errors", () => {
  test("the mass-mail right exists, is staff-only, and is not in the default staff group", () => {
    expect(permissionsFor("staff")).toContain("mailing.mass.send");
    expect(permissionsFor("client")).not.toContain("mailing.mass.send");
    expect(ALL_PERMISSIONS.filter((p) => p.key === "mailing.mass.send")).toHaveLength(1);
  });
  test("every lot C error has a French text", () => {
    for (const k of ["mass_mail_confirm_required", "mass_mail_count_changed", "mass_mail_no_recipients", "mass_mail_attachment_type", "mass_mail_attachment_too_large", "mass_mail_firm_address_missing", "unsubscribe_invalid"]) expect(ERRORS[k]?.fr).toBeTruthy();
  });
});

describe("address shared by two clients", () => {
  test("unsubscribing one client only (per-client choice) leaves the other client in", () => {
    const s = selectRecipients([
      cand({ id: "a", name: "A", email: "same@example.com", optedOut: true }),
      cand({ id: "e", name: "E", email: "same@example.com" }),
    ], {});
    expect(s.recipients.map((r) => r.clientId)).toEqual(["e"]);
    expect(s.excluded.map((x) => x.clientId)).toEqual(["a"]);
  });
  test("unsubscribing the address (both rows opted out) excludes both", () => {
    const s = selectRecipients([
      cand({ id: "a", email: "same@example.com", optedOut: true }), cand({ id: "e", email: "same@example.com", optedOut: true }), cand({ id: "b", email: "b@example.com" }),
    ], {});
    expect(s.recipients.map((r) => r.clientId)).toEqual(["b"]);
    expect(s.excluded.map((x) => x.reason)).toEqual(["opted_out", "opted_out"]);
  });
  test("an unsubscribe link still works while the firm is suspended", () => {
    expect(isGatedPath("/api/public/unsubscribe/abc.def")).toBe(false);
  });
});
