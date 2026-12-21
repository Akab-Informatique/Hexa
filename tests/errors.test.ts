import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ERRORS, errorText, frZodErrorMap, looksLikeCode, pgError, zodIssues } from "../packages/shared/src/errors.ts";
import { BrandingSchema, LicenseCheckRequestSchema } from "../packages/shared/src/index.ts";
import { TaskInput } from "../apps/instance/src/routes/tasks.ts";
import { ClientInput } from "../apps/instance/src/routes/clients.ts";

const ENGLISH = /\b(Required|Invalid|Expected|must|should|received|characters|String|Number)\b/;

/** Parses with the French map and returns every issue message. */
const messages = (schema: z.ZodTypeAny, input: unknown): string[] => {
  const r = schema.safeParse(input, { errorMap: frZodErrorMap });
  if (r.success) throw new Error("expected the input to be refused");
  return r.error.issues.map((i) => i.message);
};

describe("zod messages in French", () => {
  const cases: [string, z.ZodTypeAny, unknown][] = [
    ["task: empty body", TaskInput, {}],
    ["task: empty title", TaskInput, { title: "" }],
    ["task: wrong types", TaskInput, { title: 5, priority: "huge", dueDate: "demain", assigneeId: "x", estimateMinutes: -3 }],
    ["task: too long title and bad list", TaskInput, { title: "x".repeat(301), tags: "a", checklist: [""] }],
    ["client: empty", ClientInput, {}],
    ["client: bad enum and uuid", ClientInput, { name: "A", status: "dormant", parentId: "nope" }],
    ["branding: bad colour", BrandingSchema, { primaryColor: "red", appName: 3 }],
    ["licence check: missing", LicenseCheckRequestSchema, { userCount: -1 }],
    ["email", z.object({ email: z.string().email() }), { email: "pas-un-courriel" }],
    ["min length", z.object({ password: z.string().min(12) }), { password: "court" }],
    ["number range", z.object({ n: z.number().min(1).max(5) }), { n: 9 }],
    ["array size", z.object({ a: z.array(z.string()).min(2).max(3) }), { a: [] }],
    ["url", z.object({ u: z.string().url() }), { u: "x" }],
    ["union", z.object({ u: z.union([z.string(), z.number()]) }), { u: true }],
    ["unrecognized keys", z.object({ a: z.string() }).strict(), { a: "x", b: 1 }],
    ["date", z.object({ d: z.date() }), { d: "x" }],
    ["literal", z.object({ c: z.literal(true) }), { c: false }],
    ["custom refine with no message", z.string().refine(() => false), "x"],
  ];
  for (const [name, schema, input] of cases) {
    it(`${name} gives French only`, () => {
      const m = messages(schema, input);
      expect(m.length).toBeGreaterThan(0);
      for (const text of m) expect(text, text).not.toMatch(ENGLISH);
    });
  }

  it("says the usual things", () => {
    expect(messages(TaskInput, {})).toContain("Ce champ est obligatoire");
    expect(messages(z.object({ e: z.string().email() }), { e: "x" })).toEqual(["Adresse courriel invalide"]);
    expect(messages(z.object({ p: z.string().min(12) }), { p: "x" })).toEqual(["Doit contenir au moins 12 caractères"]);
    expect(messages(z.object({ p: z.string().min(1) }), { p: "" })).toEqual(["Ce champ est obligatoire"]);
    expect(messages(z.string().refine(() => false), "x")).toEqual(["Valeur invalide"]);
  });

  it("keeps a schema's own message", () => {
    expect(messages(z.string().refine(() => false, "Nom invalide"), "x")).toEqual(["Nom invalide"]);
  });

  it("zodIssues names the fields in French", () => {
    const r = TaskInput.safeParse({ title: "" }, { errorMap: frZodErrorMap });
    if (r.success) throw new Error("should fail");
    const { message, fields } = zodIssues(r.error);
    expect(message).toBe("Le titre est obligatoire. Entrez un titre pour continuer.");
    expect(fields).toEqual([{ path: "title", message: "Le titre est obligatoire. Entrez un titre pour continuer." }]);
  });

  it("works as the global map too", () => {
    z.setErrorMap(frZodErrorMap);
    try {
      const r = z.object({ n: z.number() }).safeParse({});
      expect(r.success ? "" : r.error.issues[0]!.message).toBe("Ce champ est obligatoire");
    } finally { z.setErrorMap(z.defaultErrorMap); }
  });
});

describe("errorText", () => {
  it("translates known codes in both languages", () => {
    expect(errorText("not_found")).toBe("Introuvable.");
    expect(errorText("not_found", "en")).toBe("Not found.");
    expect(errorText("client_required", "fr")).toBe("Le client est obligatoire. Choisissez un client dans la liste pour continuer.");
  });
  it("gives a generic French message for an unknown code, and keeps a sentence as it is", () => {
    expect(errorText("code_that_does_not_exist")).toBe("Une erreur est survenue. Réessayez.");
    expect(errorText("code_that_does_not_exist", "en")).toBe("Something went wrong. Try again.");
    expect(errorText("Déjà fait !")).toBe("Déjà fait !");
  });
  it("handles empty input", () => {
    expect(errorText("")).toBe(ERRORS.failed!.fr);
    expect(errorText(undefined, "en")).toBe(ERRORS.failed!.en);
  });
  it("has French text for every code and no English leaking into the French side", () => {
    for (const [code, t] of Object.entries(ERRORS)) {
      expect(looksLikeCode(code), code).toBe(true);
      expect(t.fr.length, code).toBeGreaterThan(2);
      expect(t.en.length, code).toBeGreaterThan(2);
      expect(t.fr, code).not.toMatch(/\b(the|is|are|cannot|must|not found|already|invalid)\b/i);
    }
  });
});

describe("database errors", () => {
  it("maps the SQLSTATEs that a person can act on", () => {
    expect(pgError("23505")).toEqual({ status: 409, error: "pg_unique" });
    expect(pgError("23503")).toEqual({ status: 409, error: "pg_foreign_key" });
    expect(pgError("23502")).toEqual({ status: 400, error: "pg_not_null" });
    expect(pgError("23514")).toEqual({ status: 400, error: "pg_check" });
    expect(pgError("22P02")).toEqual({ status: 404, error: "not_found" });
    expect(pgError("42P01")).toBeNull();
    expect(pgError(undefined)).toBeNull();
  });
  it("has the agreed French texts", () => {
    expect(errorText("pg_unique")).toBe("Cette valeur existe déjà.");
    expect(errorText("pg_foreign_key")).toBe("Élément lié introuvable ou encore utilisé.");
    expect(errorText("pg_not_null")).toBe("Champ obligatoire manquant.");
    expect(errorText("pg_check")).toBe("Valeur refusée.");
    expect(errorText("internal")).toMatch(/^Une erreur interne est survenue/);
  });
});

// ---------- Static scan: every error the API can answer has French text ----------
const SRC = path.resolve(import.meta.dirname, "../apps/instance/src");
const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(d, f.name)) : f.name.endsWith(".ts") ? [path.join(d, f.name)] : []));
const PATTERNS: RegExp[] = [
  /\berror: *"([^"]*)"/g, // c.json({ error: "code" })
  /new Fail\(\s*[^,()]+,\s*"([^"]*)"/g,
  /new ServiceError\(\s*[^,()]+,\s*"([^"]*)"/g,
  /new ImportError\(\s*"([^"]*)"/g,
  /new SiteError\(\s*"([^"]*)"/g,
  /\be\.push\("([^"]*)"\)/g, // bill validation lists (lib/bills.ts)
];
const SP = /new SpError\(\s*\d+,\s*"([^"]*)"/g; // sharepoint.ts and docs.ts routes only (bill pushes keep their own French sentences)

describe("every error the API returns is a known code", () => {
  const found: { file: string; text: string }[] = [];
  for (const f of files(SRC)) {
    const s = fs.readFileSync(f, "utf8");
    const rel = path.relative(SRC, f).replace(/\\/g, "/");
    for (const re of PATTERNS) for (const m of s.matchAll(re)) found.push({ file: rel, text: m[1]! });
    if (/lib\/sharepoint\.ts$|routes\/docs\.ts$/.test(rel)) for (const m of s.matchAll(SP)) found.push({ file: rel, text: m[1]! });
  }
  it("finds a realistic number of them", () => { expect(found.length).toBeGreaterThan(250); });
  it("none is an English sentence", () => {
    const sentences = found.filter((x) => !looksLikeCode(x.text));
    expect(sentences.map((x) => `${x.file}: ${x.text}`)).toEqual([]);
  });
  it("all are keys of ERRORS", () => {
    const missing = [...new Set(found.filter((x) => looksLikeCode(x.text) && !(x.text in ERRORS)).map((x) => x.text))].sort();
    expect(missing).toEqual([]);
  });
  it("no route answers a raw zod flatten()", () => {
    const bad = files(SRC).filter((f) => fs.readFileSync(f, "utf8").includes(".flatten()"));
    expect(bad).toEqual([]);
  });
});

describe("the running app answers in French", () => {
  it("adds the French message next to the code on every error answer", async () => {
    const { buildApp } = await import("../apps/instance/src/app.ts");
    const app = buildApp();
    const nf = await app.request("/api/nope");
    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ error: "not_found", message: "Introuvable." });
    const un = await app.request("/api/tasks");
    expect(un.status).toBe(401);
    expect(await un.json()).toEqual({ error: "unauthorized", message: ERRORS.unauthorized!.fr });
  });
});
