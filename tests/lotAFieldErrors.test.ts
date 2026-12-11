import { describe, expect, it } from "vitest";
import { z } from "zod";
import { errorField, frZodErrorMap, requiredMessage, zodIssues } from "../packages/shared/src/errors.ts";
import { failBody, invalid } from "../apps/instance/src/routes/util.ts";
import { ClientInput } from "../apps/instance/src/routes/clients.ts";
import { TaskInput } from "../apps/instance/src/routes/tasks.ts";
import { InvoiceCreateInput } from "../apps/instance/src/routes/invoicing.ts";
import { Hono } from "hono";

// A sentence the person sees must be French: no English word of the usual zod / pg / browser messages.
const ENGLISH = /\b(Required|Invalid|Expected|must|should|received|characters|String|Number|Please|fill out|is required|not found|missing|cannot|failed|error|undefined|null)\b/i;

const refused = (schema: z.ZodTypeAny, input: unknown) => {
  const r = schema.safeParse(input, { errorMap: frZodErrorMap });
  if (r.success) throw new Error("expected the input to be refused");
  return zodIssues(r.error);
};

describe("missing fields: French message and the faulty field named (client, task, invoice)", () => {
  const cases: [string, z.ZodTypeAny, unknown, string, RegExp][] = [
    ["client without name", ClientInput, { email: "a@b.ca" }, "name", /nom est obligatoire/i],
    ["client with a wrong email type", ClientInput, { name: "A", email: 5 }, "email", /Courriel/],
    ["task without title", TaskInput, { clientId: "6f1b3b3e-8a0e-4d6c-9d3b-2f2f2f2f2f2f" }, "title", /titre est obligatoire/i],
    ["task with a bad priority", TaskInput, { title: "T", priority: "huge" }, "priority", /Priorité/],
    ["invoice without client", InvoiceCreateInput, { lines: [{ description: "x", quantity: 1, unitPrice: 5 }] }, "clientId", /client est obligatoire/i],
    ["invoice without lines", InvoiceCreateInput, { clientId: "6f1b3b3e-8a0e-4d6c-9d3b-2f2f2f2f2f2f", lines: [] }, "lines", /aucune ligne/i],
    ["invoice with an empty body", InvoiceCreateInput, {}, "clientId", /obligatoire/i],
  ];
  for (const [name, schema, input, field, text] of cases) {
    it(name, () => {
      const out = zodIssues((schema.safeParse(input, { errorMap: frZodErrorMap }) as { error: z.ZodError }).error ?? new z.ZodError([]));
      expect(out.field).toBe(field);
      expect(out.fields[0]!.path).toBe(field);
      expect(out.message).toMatch(text);
      expect(out.message).not.toMatch(ENGLISH);
      for (const f of out.fields) expect(f.message).not.toMatch(ENGLISH);
      expect(refused(schema, input).message).toBe(out.message);
    });
  }

  it("says what to do, not only what is wrong", () => {
    const m = refused(ClientInput, { name: "A", email: 5 }).message;
    expect(m).toMatch(/Corrigez ce champ puis réessayez\./);
    expect(requiredMessage("email")).toBe("Le courriel est obligatoire. Entrez une adresse courriel pour continuer.");
    expect(requiredMessage("phone")).toBe("Le champ « Téléphone » est obligatoire. Remplissez-le pour continuer.");
  });
});

describe("known validation codes name their field", () => {
  it("client_required -> clientId, no_lines -> lines, in French", () => {
    for (const [code, field] of [["client_required", "clientId"], ["no_lines", "lines"], ["label_required", "label"], ["unknown_parent", "parentId"], ["invalid_assignee", "assigneeIds"]] as const) {
      const b = failBody(code) as { error: string; message: string; field?: string };
      expect(errorField(code)).toBe(field);
      expect(b.field).toBe(field);
      expect(b.message).not.toMatch(ENGLISH);
      expect(b.message).toMatch(/\.$/);
    }
    expect((failBody("not_found") as { field?: string }).field).toBeUndefined();
  });

  it("the validation answer of a route is { error, message (French), field, fields }", async () => {
    const app = new Hono();
    app.post("/clients", async (c) => invalid(c, (ClientInput.safeParse(await c.req.json(), { errorMap: frZodErrorMap }) as { error: z.ZodError }).error));
    app.post("/invoices", async (c) => invalid(c, (InvoiceCreateInput.safeParse(await c.req.json(), { errorMap: frZodErrorMap }) as { error: z.ZodError }).error));
    for (const [path, body, field] of [["/clients", {}, "name"], ["/invoices", { clientId: "6f1b3b3e-8a0e-4d6c-9d3b-2f2f2f2f2f2f" }, "lines"]] as const) {
      const res = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(res.status).toBe(400);
      const j = (await res.json()) as { error: string; message: string; field: string; fields: { path: string }[] };
      expect(j.error).toBe("validation");
      expect(j.field).toBe(field);
      expect(j.fields.map((f) => f.path)).toContain(field);
      expect(j.message).not.toMatch(ENGLISH);
    }
  });
});
