import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { OrderError, assignChecklistItem, myChecklistPoints, recordMentions, reorderChecklist } from "../apps/instance/src/lib/taskMentions.ts";

const db = (p: PGlite) => ({ query: async (sql: string, params?: unknown[]) => { const r = await p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; } });
const A = "00000000-0000-0000-0000-0000000000a1", B = "00000000-0000-0000-0000-0000000000a2", OFF = "00000000-0000-0000-0000-0000000000a3", CLI = "00000000-0000-0000-0000-0000000000a4", PRIV = "00000000-0000-0000-0000-0000000000a5";

async function setup() {
  const p = new PGlite();
  await p.exec(`
    create table users (id uuid primary key, name text, kind text default 'staff', active boolean default true);
    create table clients (id uuid primary key default gen_random_uuid(), name text);
    create table tasks (id uuid primary key default gen_random_uuid(), title text, visibility text default 'team', created_by uuid, status text default 'todo', merged_into_id uuid, client_id uuid, due_date date);
    create table task_assignees (task_id uuid, user_id uuid);
    create table task_viewers (task_id uuid, user_id uuid);
    create table task_checklist (id uuid primary key default gen_random_uuid(), task_id uuid, text text, done boolean default false, position int default 0);
    create table task_notes (id uuid primary key default gen_random_uuid(), task_id uuid, user_id uuid, body text, audience text default 'internal');
    create table notifications (id uuid primary key default gen_random_uuid(), user_id uuid, kind text, title text, body text default '', link text default '', task_id uuid, client_id uuid, dedupe_key text, read_at timestamptz);
    create unique index on notifications (user_id, dedupe_key) where dedupe_key is not null;
    insert into users values ('${A}','Alice'),('${B}','Bob'),('${OFF}','Off'),('${CLI}','Client');
    update users set active = false where id = '${OFF}'; update users set kind = 'client' where id = '${CLI}';
    insert into users values ('${PRIV}','Priv');`);
  await p.exec(readFileSync("apps/instance/migrations/0061_task_note_mentions.sql", "utf8"));
  const task = async (visibility = "team") => ((await p.query("insert into tasks (title, visibility, created_by) values ('T', $1, $2) returning id", [visibility, A])).rows[0] as { id: string });
  const item = async (t: string, text: string, pos: number) => ((await p.query("insert into task_checklist (task_id, text, position) values ($1,$2,$3) returning id", [t, text, pos])).rows[0] as any).id as string;
  const note = async (t: string) => ((await p.query("insert into task_notes (task_id, user_id, body) values ($1,$2,'x') returning id", [t, A])).rows[0] as any).id as string;
  return { p, d: db(p), task, item, note };
}

describe("migration 0061", () => {
  it("is additive", () => {
    const sql = readFileSync("apps/instance/migrations/0061_task_note_mentions.sql", "utf8").toLowerCase();
    expect(sql).not.toMatch(/drop (table|column|constraint)|delete from|truncate/);
  });
});

describe("checklist order", () => {
  it("keeps the new order", async () => {
    const { d, task, item } = await setup();
    const t = (await task()).id; const [x, y, z] = [await item(t, "x", 0), await item(t, "y", 1), await item(t, "z", 2)];
    await reorderChecklist(d, t, [z, x, y]);
    const r = await d.query("select text from task_checklist where task_id = $1 order by position", [t]);
    expect(r.rows.map((x) => x.text)).toEqual(["z", "x", "y"]);
  });
  it("refuses ids of another task, duplicates and missing ids", async () => {
    const { d, task, item } = await setup();
    const t = (await task()).id, o = (await task()).id; const x = await item(t, "x", 0), y = await item(t, "y", 1), foreign = await item(o, "f", 0);
    await expect(reorderChecklist(d, t, [x, foreign])).rejects.toBeInstanceOf(OrderError);
    await expect(reorderChecklist(d, t, [x, x])).rejects.toBeInstanceOf(OrderError);
    await expect(reorderChecklist(d, t, [x])).rejects.toBeInstanceOf(OrderError);
    expect((await d.query("select position from task_checklist where id = $1", [y])).rows[0].position).toBe(1);
  });
});

describe("mentions", () => {
  const base = (o: Partial<Parameters<typeof recordMentions>[1]>) => ({ taskTitle: "T", authorId: A, authorName: "Alice", authorIsStaff: true, audience: "internal", ...o }) as Parameters<typeof recordMentions>[1];
  it("notifies the right person with a link to the task", async () => {
    const { d, task, note } = await setup();
    const t = (await task()).id, n = await note(t);
    expect(await recordMentions(d, base({ noteId: n, taskId: t, ids: [B] }))).toEqual([B]);
    const r = await d.query("select user_id, link, kind from notifications");
    expect(r.rows).toEqual([{ user_id: B, link: `/tasks?open=${t}`, kind: "mention" }]);
    expect((await d.query("select user_id from task_note_mentions")).rows.map((x) => x.user_id)).toEqual([B]);
  });
  it("ignores inactive, client-kind, unknown and non-seeing users", async () => {
    const { d, task, note } = await setup();
    const t = (await task("private")).id, n = await note(t);
    const ids = await recordMentions(d, base({ noteId: n, taskId: t, ids: [OFF, CLI, PRIV, B, "00000000-0000-0000-0000-0000000000ff"] }));
    expect(ids).toEqual([]);
    expect((await d.query("select 1 from notifications")).rowCount).toBe(0);
  });
  it("a client author or a client-audience note cannot mention", async () => {
    const { d, task, note } = await setup();
    const t = (await task()).id, n = await note(t);
    expect(await recordMentions(d, base({ noteId: n, taskId: t, ids: [B], authorIsStaff: false }))).toEqual([]);
    expect(await recordMentions(d, base({ noteId: n, taskId: t, ids: [B], audience: "client" }))).toEqual([]);
    expect((await d.query("select 1 from notifications")).rowCount).toBe(0);
  });
});

describe("tag a colleague on a checklist point", () => {
  const o = (t: string, i: string, userId: string | null) => ({ itemId: i, taskId: t, taskTitle: "T", actorId: A, actorName: "Alice", userId });
  it("notifies, and the point shows in the colleague's list", async () => {
    const { d, task, item } = await setup();
    const t = (await task()).id, i = await item(t, "Appeler le client", 0);
    await assignChecklistItem(d, o(t, i, B));
    expect((await d.query("select user_id, kind, body, link from notifications")).rows).toEqual([{ user_id: B, kind: "checklist_assign", body: "Appeler le client", link: `/tasks?open=${t}` }]);
    expect((await myChecklistPoints(d, B)).map((x) => x.text)).toEqual(["Appeler le client"]);
    expect(await myChecklistPoints(d, A)).toEqual([]);
    await assignChecklistItem(d, o(t, i, null));
    expect(await myChecklistPoints(d, B)).toEqual([]);
  });
  it("refuses an invalid, inactive, client or non-seeing user", async () => {
    const { d, task, item } = await setup();
    const t = (await task("private")).id, i = await item(t, "p", 0);
    for (const u of [OFF, CLI, PRIV, B, "00000000-0000-0000-0000-0000000000ff"]) await expect(assignChecklistItem(d, o(t, i, u))).rejects.toBeInstanceOf(OrderError);
    expect((await d.query("select 1 from notifications")).rowCount).toBe(0);
  });
});
