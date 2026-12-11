import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { relationRow, relationView, type RelationKind } from "../packages/shared/src/clientRelations.ts";

/** One stored row, read from either side exactly as the API does (relationView on the row, seen from the open client). */
async function setup() {
  const p = new PGlite();
  await p.exec(`create table clients (id uuid primary key default gen_random_uuid(), name text);
    create table users (id uuid primary key default gen_random_uuid());`);
  // the real migration (clients, users and gen_random_uuid are available)
  const { readFileSync } = await import("node:fs");
  const sql = readFileSync("apps/instance/migrations/0040_client_types_relations.sql", "utf8");
  await p.exec(sql.replace(/alter table clients add column if not exists client_type[^;]*;/, "").replace(/-- Where the client came from\.[\s\S]*$/, ""));
  const ids: Record<string, string> = {};
  for (const n of ["Marie", "Jean", "Léa"]) ids[n] = ((await p.query("insert into clients (name) values ($1) returning id", [n])).rows[0] as any).id;
  const link = async (self: string, other: string, kind: RelationKind) => {
    const row = relationRow(ids[self]!, ids[other]!, kind);
    await p.query("insert into client_relations (client_a, client_b, kind) values ($1,$2,$3) on conflict do nothing", [row.a, row.b, row.kind]);
  };
  const seenBy = async (self: string) => {
    const r = await p.query("select client_a, client_b, kind from client_relations where client_a = $1 or client_b = $1", [ids[self]]);
    return r.rows.map((x: any) => { const v = relationView({ a: x.client_a, b: x.client_b, kind: x.kind }, ids[self]!)!; return { name: Object.keys(ids).find((k) => ids[k] === v.other), kind: v.kind }; });
  };
  return { p, link, seenBy };
}

describe("personnes liées (pglite)", () => {
  it("conjoint(e): one link shows on both records", async () => {
    const { link, seenBy } = await setup();
    await link("Marie", "Jean", "spouse");
    expect(await seenBy("Marie")).toEqual([{ name: "Jean", kind: "spouse" }]);
    expect(await seenBy("Jean")).toEqual([{ name: "Marie", kind: "spouse" }]);
  });
  it("parent / enfant are inverted on the other record, whichever side created it", async () => {
    const { link, seenBy } = await setup();
    await link("Marie", "Léa", "child"); // Léa is Marie's child
    expect(await seenBy("Marie")).toEqual([{ name: "Léa", kind: "child" }]);
    expect(await seenBy("Léa")).toEqual([{ name: "Marie", kind: "parent" }]);
    await link("Léa", "Jean", "parent"); // Jean is Léa's parent, created from Léa's page
    expect(await seenBy("Jean")).toEqual([{ name: "Léa", kind: "child" }]);
    expect((await seenBy("Léa")).map((x) => `${x.name}:${x.kind}`).sort()).toEqual(["Jean:parent", "Marie:parent"]);
  });
  it("linking the same pair twice does not duplicate", async () => {
    const { link, seenBy } = await setup();
    await link("Marie", "Jean", "spouse"); await link("Jean", "Marie", "spouse");
    expect(await seenBy("Marie")).toHaveLength(1);
  });
});
