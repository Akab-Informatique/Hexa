// Seed profile "demo": a fully fictional accounting firm (see demoData.ts) with about a year of history, dated relative to
// today so the data is always fresh. Deterministic (fixed-seed PRNG). Runs once, on a brand-new database, through the same
// helpers the app uses for totals, taxes, numbering and time billing.
import { randomUUID } from "node:crypto";
import PDFDocument from "pdfkit";
import { addDays, adminFeeDescription, computeInvoice, computeWithAdminFee, DEFAULT_RATES, mondayOf, parseISODate, toISODate, todayISO } from "@hexa/shared/billing";
import { relationRow } from "@hexa/shared/clientRelations";
import { chargesFor, type ServiceLine } from "@hexa/shared/contractCharges";
import { centsToDecimal, chargePeriodKeyText } from "@hexa/shared/productSale";
import { hashPassword } from "../auth/crypto.ts";
import { pool, setSetting } from "../db.ts";
import { uuidFromKey } from "../lib/billingKeys.ts";
import { billSnapshot, confirmationText, deviceLabel, eventHash, GENESIS_HASH, inTx, sha256Hex, type Actor, type EventFields } from "../lib/bills.ts";
import { fullCreditLines } from "../lib/creditFromInvoice.ts";
import { buildInvoiceLines, type ItemForLine } from "../lib/invoiceLines.ts";
import { allocateNumber } from "../lib/numberingDb.ts";
import { billTimeEntries } from "../lib/timeBilling.ts";
import {
  BILL_ACCOUNTS, BILL_CENTRES, BILL_VENDOR_PROFILES, COMPANIES, DEMO_PASSWORD, FIRM, FIRST, LAST, MONTHS_FR, PEOPLE, SERVICES, STAFF, type DemoCompany,
} from "./demoData.ts";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// ------------------------------------------------------------------ small helpers
function rngOf(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = rngOf(20261215);
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const chance = (p: number) => rnd() < p;
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
const round15 = (n: number) => Math.max(15, Math.round(n / 15) * 15);

const dow = (d: string) => parseISODate(d).getUTCDay();
const isWeekday = (d: string) => dow(d) !== 0 && dow(d) !== 6;
const addMonthsISO = (d: string, n: number) => { const x = parseISODate(d); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + n); return toISODate(x); };
const lastOfMonth = (d: string) => addDays(addMonthsISO(d, 1), -1);
const frDate = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS_FR[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const ts = (d: string, h = 15) => `${d}T${String(h).padStart(2, "0")}:00:00Z`;
const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const phone = () => `819 555-01${String(int(10, 99))}`;

async function bulk(db: Pick<typeof pool, "query">, table: string, cols: [string, string][], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 400) {
    const part = rows.slice(i, i + 400);
    await db.query(
      `insert into ${table} (${cols.map((c) => c[0]).join(",")}) select * from unnest(${cols.map((c, j) => `$${j + 1}::${c[1]}[]`).join(",")})`,
      cols.map((_, j) => part.map((r) => r[j])));
  }
}

interface Client { id: string; name: string; business: boolean; comp?: DemoCompany; tech: string; flat: Set<string>; contractId?: string; feeOn: boolean; terms: number; idx: number }
interface Spec { id: string; client: Client; family: string; title: string; start: string; due: string; est: number; impot: boolean; user: string; extra: string[]; rate?: number }
interface Entry { id: string; user: string; date: string; min: number; client: string | null; task: string | null; desc: string; billable: boolean; billMin: number | null; type: string }

export async function seedDemoFirm(adminId: string): Promise<void> {
  const today = todayISO();
  const thisMonth = today.slice(0, 7) + "-01";
  const lastMonth = addMonthsISO(today, -1);
  const periodFrom = addDays(today, -300);
  const yearNow = Number(today.slice(0, 4));
  const rates = { ...DEFAULT_RATES };
  const FEE_PERCENT = 5;
  const counts: Record<string, number> = {};
  const count = (k: string, n = 1) => { counts[k] = (counts[k] ?? 0) + n; };

  // ---------------------------------------------------------------- firm settings
  await setSetting("accounting", {
    legalName: FIRM.name, firmAddress: FIRM.address, phone: FIRM.phone, email: FIRM.email, website: FIRM.website, gstNumber: FIRM.gstNumber, qstNumber: FIRM.qstNumber,
    paymentInstructions: FIRM.paymentInstructions, invoiceFooter: FIRM.invoiceFooter, invoicePrefix: "F-", creditPrefix: "NC-", invoiceDigits: 5, paymentTermsDays: 30,
    fromName: FIRM.name, adminFee: { enabled: true, percent: FEE_PERCENT },
  });
  await setSetting("billing.defaultHourlyRate", 125);

  // ---------------------------------------------------------------- staff and groups
  const hash = await hashPassword(DEMO_PASSWORD);
  const groups = new Map<string, string>((await pool.query("select id, slug from groups")).rows.map((r) => [r.slug as string, r.id as string]));
  const staff: Record<string, string> = {};
  for (const s of STAFF) {
    if (s.key === "pres") {
      // The first administrator the console created becomes the demo president (same login on every demo instance).
      await pool.query("update users set email=$2, name=$3, password_hash=$4, must_change_password=false, phone=$5, locale='fr' where id=$1", [adminId, s.email, s.name, hash, s.phone]);
      staff[s.key] = adminId;
    } else {
      const r = await pool.query("insert into users (kind, email, name, password_hash, must_change_password, phone, locale) values ('staff',$1,$2,$3,false,$4,'fr') returning id", [s.email, s.name, hash, s.phone]);
      staff[s.key] = r.rows[0].id;
      await pool.query("insert into user_groups values ($1,$2)", [staff[s.key], groups.get(s.group)]);
    }
    await pool.query("insert into hr_profiles (user_id, job_title, hire_date, phone, hourly_wage, vacation_hours, sick_days) values ($1,$2,$3,$4,$5,$6,$7)", [staff[s.key], s.title, s.hired, s.phone, s.wage, int(20, 90), int(1, 4)]);
    count("employés");
  }
  const techs = [staff.jul!, staff.sab!, staff.mat!];

  // ---------------------------------------------------------------- services catalogue
  const serviceId = new Map<string, string>();
  for (const s of SERVICES) {
    const r = await pool.query("insert into services (name, kind, price_cents, taxable) values ($1,$2,$3,$4) returning id", [s.name, s.kind, s.cents, s.taxable]);
    serviceId.set(s.name, r.rows[0].id);
  }

  // ---------------------------------------------------------------- clients
  const clients: Client[] = [];
  const insertClient = async (o: { name: string; business: boolean; city: string; fye: string; title?: string; cls?: string; tps?: string; flags?: string; software?: string; contactName: string; contactEmail: string; terms?: number; fee: boolean; rate?: number; sector?: string; nonprofit?: boolean }) => {
    const n = clients.length + 1;
    const created = addDays(today, -int(250, 1300));
    const street = `${int(10, 980)}, ${pick(["rue des Érables", "boulevard des Récollets", "rue Notre-Dame", "avenue des Pins", "rue Saint-Georges", "chemin du Lac", "rue Laviolette", "rue Radisson"])}`;
    const postal = `G${pick([8, 9, 0, 1])}${pick(["A", "B", "C", "T", "X", "Z"])} ${int(1, 9)}${pick(["A", "B", "C", "E", "H", "J"])}${int(1, 9)}`;
    const r = await pool.query(
      `insert into clients (name, legal_name, status, business_number, fiscal_year_end, phone, email, website, address, city, province, postal_code, notes, class_key, billing_email, terms_days,
         admin_fee_enabled, identification_number, neq, tax_frequency, das_frequency, software, client_type, hourly_rate, created_by, created_at, updated_at)
       values ($1,$1,'active',$2,$3,$4,$5,$6,$7,$8,'QC',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23) returning id`,
      [o.name, o.business ? `999${String(100000 + n * 137).slice(0, 6)} RC0001` : "", o.fye, phone(), o.contactEmail, o.business ? `https://${slug(o.name)}.test` : "", street, o.city, postal,
        o.business ? `${o.sector ?? ""}. Dossier fictif de démonstration.` : "Dossier fictif de démonstration.", o.cls ?? null, o.contactEmail, o.terms ?? null, o.fee,
        o.business ? `999${String(200000 + n * 211).slice(0, 6)} RT0001` : "", o.business ? `9990000${String(100 + n).slice(-3)}` : "",
        o.tps === "m" ? "monthly" : o.tps === "q" ? "quarterly" : "", o.flags?.includes("P") ? "monthly" : "", o.software ?? "", o.business ? "business" : "individual", o.rate ?? null, adminId, ts(created)]);
    const id = r.rows[0].id as string;
    return { id, name: o.name, business: o.business, idx: clients.length, tech: techs[clients.length % 3]!, flat: new Set<string>(), feeOn: o.fee, terms: o.terms ?? 30 } as Client;
  };
  const addContact = async (c: Client, name: string, email: string, title: string, primary: boolean, userId?: string) => {
    const k = await pool.query("insert into client_contacts (client_id, name, email, phone, title, is_primary, is_billing, user_id) values ($1,$2,$3,$4,$5,$6,$6,$7) returning id", [c.id, name, email, phone(), title, primary, userId ?? null]);
    if (primary) await pool.query("update clients set billing_contact_id = $2, billing_email = $3 where id = $1", [c.id, k.rows[0].id, email]);
    return k.rows[0].id as string;
  };

  const compClients: Client[] = [];
  const used = new Set<string>();
  for (const comp of COMPANIES) {
    let first = pick(FIRST), last = pick(LAST);
    while (used.has(first + last)) { first = pick(FIRST); last = pick(LAST); }
    used.add(first + last);
    const contactName = comp.portal ? "Sylvain Lemay" : `${first} ${last}`;
    const email = comp.portal ? "client@demo.test" : `${slug(first)}.${slug(last)}@${slug(comp.name).split("-").slice(0, 2).join("")}.test`;
    const c = await insertClient({ name: comp.name, business: true, city: comp.city, fye: comp.fye, cls: comp.cls, tps: comp.tps, flags: comp.flags, software: comp.software, contactName, contactEmail: email, terms: comp.terms ?? (clients.length % 5 === 3 ? 15 : clients.length % 7 === 4 ? 45 : undefined), fee: comp.adminFee !== false, rate: chance(0.3) ? pick([120, 130, 140]) : undefined, sector: comp.sector });
    c.comp = comp;
    if (!comp.portal) await addContact(c, contactName, email, comp.title, true);
    if (chance(0.5)) await addContact(c, `${pick(FIRST)} ${pick(LAST)}`, `comptabilite@${slug(comp.name).split("-").slice(0, 2).join("")}.test`, "Adjoint(e) administratif(ve)", false);
    clients.push(c); compClients.push(c);
    count("clients corporatifs");
  }
  const people: Client[] = [];
  const personByKey = new Map<string, Client>();
  for (const p of PEOPLE) {
    const name = `${p.first} ${p.last}`;
    const c = await insertClient({ name, business: false, city: p.city, fye: "12-31", contactName: name, contactEmail: `${slug(p.first)}.${slug(p.last)}@courriel.test`, fee: p.selfEmployed === true, rate: 95, cls: pick(["bronze", "bronze", "silver"]) });
    await pool.query("update clients set notes = $2 where id = $1", [c.id, `${p.job}. Dossier fictif de démonstration.`]);
    await addContact(c, name, `${slug(p.first)}.${slug(p.last)}@courriel.test`, "Client", true);
    clients.push(c); people.push(c); personByKey.set(`${p.first} ${p.last}`, c);
    count("clients particuliers");
  }

  // Linked persons: couples, the Dubois family, and owners of businesses.
  const link = async (a: Client, b: Client, kind: "spouse" | "child" | "other", label = "") => {
    const row = relationRow(a.id, b.id, kind);
    await pool.query("insert into client_relations (client_a, client_b, kind, label, created_by) values ($1,$2,$3,$4,$5) on conflict do nothing", [row.a, row.b, row.kind, label, adminId]);
    count("liens entre clients");
  };
  const byCouple = new Map<string, Client[]>();
  PEOPLE.forEach((p, i) => { if (p.couple) byCouple.set(p.couple, [...(byCouple.get(p.couple) ?? []), people[i]!]); });
  for (const [, pair] of byCouple) await link(pair[0]!, pair[1]!, "spouse");
  const dub = byCouple.get("dubois")!;
  for (const child of [personByKey.get("Alice Dubois")!, personByKey.get("Nathan Dubois")!]) for (const parent of dub) await link(parent, child, "child");
  await link(personByKey.get("Simon Bergeron")!, compClients.find((c) => c.name.startsWith("Plomberie"))!, "other", "Propriétaire");
  await link(personByKey.get("Étienne Boucher")!, compClients.find((c) => c.name.startsWith("Studio"))!, "other", "Propriétaire");
  await link(personByKey.get("Sylvie Hamelin")!, compClients.find((c) => c.name.startsWith("Immeubles"))!, "other", "Actionnaire");

  // ---------------------------------------------------------------- contracts and their service lines
  const contractCharges: { client: Client; contractId: string; name: string; lineId: string; ch: ReturnType<typeof chargesFor>[number] }[] = [];
  const addContract = async (c: Client, o: { name: string; kind: "recurring" | "hourly"; cycle: "monthly" | "yearly"; amount?: number; rate?: number; startsOn: string; service?: string; cents?: number; svcKind?: "monthly" | "yearly"; flat?: string }) => {
    const k = await pool.query(
      `insert into client_contracts (client_id, name, kind, amount, hourly_rate, cycle, starts_on, status, billing_period, notes) values ($1,$2,$3,$4,$5,$6,$7,'active',$8,'Contrat fictif de démonstration.') returning id`,
      [c.id, o.name, o.kind, o.amount ?? 0, o.rate ?? null, o.cycle, o.startsOn, o.cycle]);
    const contractId = k.rows[0].id as string;
    c.contractId = contractId;
    for (const f of o.flat ?? "") c.flat.add(f);
    count("contrats");
    if (o.kind !== "recurring" || !o.service) return;
    const sv = await pool.query("insert into contract_services (contract_id, service_id, name, kind, unit_price_cents, quantity, added_on) values ($1,$2,$3,$4,$5,1,$6) returning id", [contractId, serviceId.get(o.service), o.name, o.svcKind, o.cents, o.startsOn]);
    const line: ServiceLine = { id: sv.rows[0].id, name: o.name, kind: o.svcKind!, priceCents: o.cents!, quantity: 1, addedOn: o.startsOn };
    const charges = chargesFor({ billingPeriod: o.cycle, startsOn: o.startsOn, endsOn: null }, [line], today);
    for (const ch of charges) contractCharges.push({ client: c, contractId, name: o.name, lineId: line.id, ch });
    if (charges.length) await pool.query("update client_contracts set billed_through = $2 where id = $1", [contractId, charges[charges.length - 1]!.date]);
  };
  for (const c of compClients) {
    const comp = c.comp!;
    const start = addMonthsISO(today, -(11 + (c.idx % 4)));
    if (comp.contract === "m") {
      await addContract(c, { name: (comp.amount ?? 0) >= 900 ? "Tenue de livres, paie et taxes" : "Tenue de livres mensuelle", kind: "recurring", cycle: "monthly", amount: comp.amount, startsOn: start, service: (comp.amount ?? 0) >= 900 ? "Tenue de livres, paie et taxes" : "Tenue de livres mensuelle", cents: Math.round((comp.amount ?? 0) * 100), svcKind: "monthly", flat: "BPTR" });
    } else if (comp.contract === "y") {
      await addContract(c, { name: "Mission de compilation annuelle", kind: "recurring", cycle: "yearly", amount: comp.amount, startsOn: addDays(today, -(40 + c.idx * 9)), service: "Mission de compilation annuelle", cents: Math.round((comp.amount ?? 0) * 100), svcKind: "yearly", flat: "FX" });
    } else if (comp.contract === "h") {
      await addContract(c, { name: "Honoraires à taux horaire", kind: "hourly", cycle: "monthly", rate: comp.rate, startsOn: start });
    }
  }
  for (const nm of ["Gilles Paquette", "Denise Lamothe-Paquette", "Raymond Fortier", "Lucie Gagné-Fortier"]) {
    await addContract(personByKey.get(nm)!, { name: "Déclarations de revenus T1 / TP-1 (forfait)", kind: "recurring", cycle: "yearly", amount: 325, startsOn: `${yearNow}-02-01`, service: "Déclarations de revenus T1 / TP-1 (forfait)", cents: 32500, svcKind: "yearly", flat: "1" });
  }
  // Charges become work to bill (pending), once each, with the same keys the app's own billing run uses.
  await bulk(pool, "billing_items", [["client_id", "uuid"], ["source", "text"], ["source_id", "uuid"], ["contract_id", "uuid"], ["description", "text"], ["quantity", "numeric"], ["unit_price", "numeric"], ["work_date", "date"], ["status", "text"], ["taxable", "boolean"]],
    contractCharges.map((x) => [x.client.id, "contract", uuidFromKey(chargePeriodKeyText(x.contractId, x.lineId, x.ch.periodStart)), x.contractId, `${x.name} · ${x.ch.description}${x.ch.prorated ? ` — prorata ${x.ch.days}/${x.ch.periodDays} j` : ""}`.slice(0, 500), 1, centsToDecimal(x.ch.cents), x.ch.date, "pending", true]));

  // ---------------------------------------------------------------- tasks
  const specs: Spec[] = [];
  const add = (client: Client, family: string, title: string, start: string, due: string, est: number, o: { impot?: boolean; user?: string; extra?: string[]; rate?: number } = {}) => {
    if (due < periodFrom || start > addDays(today, 14)) return;
    specs.push({ id: randomUUID(), client, family, title, start, due, est, impot: o.impot ?? false, user: o.user ?? client.tech, extra: o.extra ?? [], rate: o.rate });
  };
  for (const c of compClients) {
    const f = c.comp!.flags, comp = c.comp!;
    for (let k = -11; k <= 0; k++) {
      const M = addMonthsISO(today, k), next = addMonthsISO(M, 1), m = Number(M.slice(5, 7)), yr = M.slice(0, 4);
      if (f.includes("B")) add(c, "B", `Tenue de livres – ${MONTHS_FR[m - 1]} ${yr}`, next, addDays(next, 14), int(150, 420));
      if (f.includes("P")) add(c, "P", `Paie et remises – ${MONTHS_FR[m - 1]} ${yr}`, M, lastOfMonth(M), int(90, 150), { user: c.idx % 2 === 0 ? staff.kar! : c.tech });
      if (f.includes("T") && comp.tps === "m") add(c, "T", `Déclaration TPS/TVQ – ${MONTHS_FR[m - 1]} ${yr}`, addDays(next, 9), lastOfMonth(next), int(60, 110));
      if (f.includes("T") && comp.tps === "q" && m % 3 === 0) add(c, "T", `Déclaration TPS/TVQ – T${m / 3} ${yr}`, addDays(next, 4), lastOfMonth(next), int(70, 120));
    }
    if (f.includes("R")) add(c, "R", `T4 / RL-1 – ${yearNow - 1}`, `${yearNow}-01-15`, `${yearNow}-02-28`, int(90, 180), { user: staff.kar! });
    for (const y of [yearNow - 1, yearNow]) {
      const fye = `${y}-${comp.fye}`;
      const fyeD = comp.fye.endsWith("-31") || comp.fye.endsWith("-30") ? lastOfMonth(`${y}-${comp.fye.slice(0, 2)}-01`) : fye;
      if (f.includes("F")) add(c, "F", `États financiers – exercice terminé le ${frDate(fyeD)}`, addDays(fyeD, 20), addDays(fyeD, 90), int(360, 600), { extra: chance(0.6) ? [staff.pres!] : [] });
      if (f.includes("X")) add(c, "X", `Déclaration T2 / CO-17 – exercice ${y}`, addDays(fyeD, 90), addDays(fyeD, 180), int(240, 360), { impot: true, user: staff.mat!, extra: [staff.pres!] });
    }
    for (let i = int(1, 2); i > 0; i--) {
      const s = addDays(today, -int(5, 200));
      const [title, impot] = pick<[string, boolean]>([["Réponse à l'avis de cotisation", true], ["Demande de remboursement TPS/TVQ", false], ["Mise à jour du dossier client", false], ["Budget de caisse pour l'année suivante", false], ["Planification de la rémunération (salaire ou dividendes)", false], ["Demande de ristourne de taxes sur intrants", false]]);
      add(c, "O", title, s, addDays(s, int(7, 25)), int(60, 180), { impot });
    }
  }
  PEOPLE.forEach((p, i) => {
    const c = people[i]!;
    const user = p.selfEmployed || p.couple ? staff.mat! : pick([staff.sab!, staff.jul!]);
    add(c, "T1", `Déclaration T1 / TP-1 – ${yearNow - 1}${p.selfEmployed ? " (travailleur autonome)" : ""}`, `${yearNow}-02-20`, `${yearNow}-${p.selfEmployed ? "06-15" : "04-30"}`, int(120, 240), { impot: true, user });
    if (p.couple && !p.student) add(c, "O", "Planification fiscale de fin d'année", `${yearNow}-11-25`, `${yearNow}-12-${int(18, 31)}`, int(60, 90), { user });
    if (i % 4 === 1) add(c, "O", pick(["Acomptes provisionnels – révision", "Demande de crédit pour maintien à domicile", "Réponse à l'avis de cotisation"]), addDays(today, -int(10, 90)), addDays(today, int(-30, 20)), int(45, 120), { impot: true, user });
  });

  const priorityOf = (due: string, status: string) => status === "done" ? "normal" : due < today ? "urgent" : due <= addDays(today, 7) ? "high" : chance(0.2) ? "low" : "normal";
  const statusOf = (s: Spec): { status: string; completed: string | null } => {
    const r = rnd();
    const doneAt = () => { const d = addDays(s.due, -int(0, 6)); const x = d > today ? today : d < s.start ? s.start : d; return x; };
    if (s.due < addDays(today, -12)) return r < 0.94 ? { status: "done", completed: doneAt() } : { status: r < 0.97 ? "blocked" : "doing", completed: null };
    if (s.due < today) return r < 0.6 ? { status: "done", completed: doneAt() } : { status: "doing", completed: null };
    if (s.start > today) return { status: "todo", completed: null };
    return { status: r < 0.45 ? "doing" : r < 0.65 ? "taken" : r < 0.9 ? "todo" : "blocked", completed: null };
  };
  const st = new Map<string, { status: string; completed: string | null }>();
  for (const s of specs) st.set(s.id, statusOf(s));
  await bulk(pool, "tasks", [["id", "uuid"], ["title", "text"], ["status", "text"], ["priority", "text"], ["assignee_id", "uuid"], ["created_by", "uuid"], ["client_id", "uuid"], ["start_date", "date"], ["due_date", "date"], ["estimate_minutes", "int"], ["task_type", "text"], ["completed_at", "timestamptz"], ["created_at", "timestamptz"], ["updated_at", "timestamptz"]],
    specs.map((s) => { const x = st.get(s.id)!; const created = ts(addDays(s.start, -2) < periodFrom ? periodFrom : addDays(s.start, -2), 13); return [s.id, s.title, x.status, priorityOf(s.due, x.status), s.user, adminId, s.client.id, s.start, s.due, s.est, s.impot ? "impot" : "standard", x.completed ? ts(x.completed, 20) : null, created, x.completed ? ts(x.completed, 20) : created]; }));
  count("tâches", specs.length);
  count("tâches Impôt", specs.filter((s) => s.impot).length);
  await bulk(pool, "task_assignees", [["task_id", "uuid"], ["user_id", "uuid"]], specs.flatMap((s) => s.extra.filter((u) => u !== s.user).map((u) => [s.id, u])));

  const checklists: Record<string, string[]> = {
    F: ["Rapprochements bancaires complétés", "Ajustements de fin d'exercice", "Amortissement et immobilisations", "Revue par l'associée"],
    X: ["Annexes T2 (1, 8, 50)", "Revue des acomptes provisionnels", "Signature électronique du client", "Transmission et accusé de réception"],
    T1: ["Feuillets reçus (T4, RL-1, T5, RL-3)", "Déductions et crédits vérifiés", "Transmission Netfile / Clic Revenu"],
  };
  const cl: unknown[][] = [];
  for (const s of specs) {
    const items = checklists[s.family];
    if (!items) continue;
    const done = st.get(s.id)!.status === "done" ? items.length : Math.floor(rnd() * items.length);
    items.forEach((t, i) => cl.push([s.id, t, i < done, i]));
  }
  await bulk(pool, "task_checklist", [["task_id", "uuid"], ["text", "text"], ["done", "boolean"], ["position", "int"]], cl);

  const notes: unknown[][] = [];
  const internal = ["En attente des relevés bancaires du client.", "Écritures de redressement à valider avec l'associée.", "Client rejoint par téléphone : les pièces suivent cette semaine.", "Attention : changement de fréquence de remise TPS/TVQ à confirmer.", "Dossier prêt pour la revue.", "Écart de 312,40 $ au rapprochement, à analyser.", "Le client a changé de logiciel comptable en cours d'année."];
  const toClient = ["Bonjour, il nous manque le relevé de la carte de crédit de novembre pour terminer le dossier. Merci!", "Votre déclaration est prête : veuillez la consulter et nous confirmer votre accord.", "Pouvez-vous nous envoyer vos reçus de dépenses d'automobile (kilométrage) ? Merci!", "Nous avons bien reçu vos documents, le dossier est en cours de traitement."];
  for (const s of specs) {
    if (!chance(0.18)) continue;
    const cd = s.start < periodFrom ? periodFrom : s.start;
    const at = addDays(cd, int(0, 4)) > today ? today : addDays(cd, int(0, 4));
    const toCl = chance(0.3);
    notes.push([s.id, s.user, toCl ? pick(toClient) : pick(internal), toCl ? "client" : "internal", ts(at, 14)]);
  }
  await bulk(pool, "task_notes", [["task_id", "uuid"], ["user_id", "uuid"], ["body", "text"], ["audience", "text"], ["created_at", "timestamptz"]], notes);
  count("notes de tâche", notes.length);

  // ---------------------------------------------------------------- time worked (day by day, per employee)
  const entries: Entry[] = [];
  const cap = new Map<string, number>();
  const room = (u: string, d: string) => 450 - (cap.get(`${u}|${d}`) ?? 0);
  const weekdays = (from: string, to: string) => { const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) if (isWeekday(d)) out.push(d); return out; };
  const put = (e: Omit<Entry, "id">) => { cap.set(`${e.user}|${e.date}`, (cap.get(`${e.user}|${e.date}`) ?? 0) + e.min); entries.push({ id: randomUUID(), ...e }); };
  const descs: Record<string, string[]> = {
    B: ["Saisie des transactions bancaires", "Rapprochement bancaire", "Classement des pièces justificatives", "Rapprochement des cartes de crédit", "Analyse et ajustements des écritures"],
    P: ["Calcul de la paie", "Remises de retenues à la source", "Relevés d'emploi et suivi des employés"],
    T: ["Préparation de la déclaration TPS/TVQ", "Vérification des crédits de taxes sur intrants", "Transmission et paiement des taxes"],
    F: ["Préparation des états financiers", "Ajustements de fin d'exercice", "Mise en page et revue des états financiers", "Rencontre de présentation avec le client"],
    X: ["Préparation de la déclaration T2 / CO-17", "Calcul des acomptes provisionnels", "Revue de la déclaration avant transmission"],
    R: ["Préparation des feuillets T4 et RL-1", "Sommaires et transmission T4 / RL-1"],
    T1: ["Collecte et saisie des feuillets", "Préparation T1 / TP-1", "Vérification et transmission"],
    O: ["Recherche et analyse", "Communications avec le client", "Préparation de la réponse"],
  };
  for (const s of specs) {
    const x = st.get(s.id)!;
    if (x.status === "todo" || (x.status === "taken" && chance(0.5))) continue;
    const from = s.start < periodFrom ? periodFrom : s.start;
    const to = x.status === "done" ? x.completed! : today;
    if (from > to) continue;
    const days = weekdays(from, to);
    if (!days.length) continue;
    const frac = x.status === "done" ? 0.75 + rnd() * 0.5 : x.status === "blocked" ? 0.3 : 0.2 + rnd() * 0.5;
    const total = Math.round(s.est * frac);
    const n = Math.min(8, Math.max(1, Math.round(total / 150)));
    const flat = s.client.flat.has(s.family === "T1" ? "1" : s.family);
    for (let i = 0; i < n; i++) {
      const min = round15((total / n) * (0.7 + rnd() * 0.6));
      for (let tries = 0; tries < 6; tries++) {
        const d = pick(days);
        if (room(s.user, d) >= min) {
          const billable = !flat;
          put({ user: s.user, date: d, min, client: s.client.id, task: s.id, desc: pick(descs[s.family] ?? descs.O!), billable, billMin: billable && chance(0.08) ? Math.max(15, min - pick([15, 30])) : null, type: "work" });
          break;
        }
      }
    }
    // The president reviews financial statements and returns.
    if (s.extra.includes(staff.pres!) && (x.status === "done" || x.status === "doing")) {
      const d = x.status === "done" ? x.completed! : today;
      if (isWeekday(d) && room(staff.pres!, d) >= 60) put({ user: staff.pres!, date: d, min: pick([45, 60, 75, 90]), client: s.client.id, task: s.id, desc: "Revue par l'associée et signature", billable: !s.client.flat.has(s.family), billMin: null, type: "work" });
    }
  }
  // Calls and e-mails with clients, internal meetings, training and administration.
  const allDays = weekdays(periodFrom, today);
  for (const d of allDays) {
    for (const s of STAFF) {
      const u = staff[s.key]!;
      if (dow(d) === 1 && s.key !== "pres" && chance(0.9) && room(u, d) >= 45) put({ user: u, date: d, min: 45, client: null, task: null, desc: "Réunion d'équipe du lundi", billable: false, billMin: null, type: "meeting" });
      if (chance(0.35) && s.key !== "kar") {
        const c = pick(clients);
        const min = pick([15, 30, 45, 60]);
        if (room(u, d) >= min) put({ user: u, date: d, min, client: c.id, task: null, desc: pick(["Appel avec le client", "Courriels et suivi du dossier", "Rencontre de planification"]), billable: c.flat.size === 0, billMin: null, type: "work" });
      }
      const admin = s.key === "kar" ? 240 + int(0, 2) * 30 : s.key === "pres" ? 120 + int(0, 3) * 30 : chance(0.5) ? pick([30, 45, 60]) : 0;
      if (admin && room(u, d) >= admin) put({ user: u, date: d, min: admin, client: null, task: null, desc: s.key === "kar" ? "Facturation, accueil et administration" : s.key === "pres" ? "Gestion du cabinet et développement" : "Administration interne", billable: false, billMin: null, type: "meeting" });
      if (chance(0.012) && s.key !== "pres" && room(u, d) >= 180) put({ user: u, date: d, min: 180, client: null, task: null, desc: pick(["Formation continue : fiscalité des sociétés", "Webinaire sur les nouveautés TPS/TVQ", "Formation sur le logiciel comptable"]), billable: false, billMin: null, type: "training" });
    }
  }
  // Week statuses: older weeks approved (and paid), the last one waiting for the president, the current one still being typed.
  const cw = mondayOf(today), lw = addDays(cw, -7);
  const weekState = (u: string, w: string): "draft" | "submitted" | "approved" | "rejected" | "paid" => {
    if (w >= cw) return "draft";
    if (w === lw) return u === staff.mat ? "draft" : "submitted";
    if (w === addDays(lw, -7) && u === staff.sab) return "submitted";
    if (w === addDays(lw, -21) && u === staff.jul) return "rejected";
    return w < addDays(today, -56) ? "paid" : "approved";
  };
  const weeks = new Map<string, { u: string; w: string; state: ReturnType<typeof weekState> }>();
  for (const e of entries) { const w = mondayOf(e.date); weeks.set(`${e.user}|${w}`, { u: e.user, w, state: weekState(e.user, w) }); }
  const entStatus = (e: Entry) => { const s = weeks.get(`${e.user}|${mondayOf(e.date)}`)!.state; return s === "paid" ? "approved" : s; };
  await bulk(pool, "timesheet_entries", [["id", "uuid"], ["user_id", "uuid"], ["work_date", "date"], ["minutes", "int"], ["client_id", "uuid"], ["task_id", "uuid"], ["description", "text"], ["billable", "boolean"], ["status", "text"], ["approved_by", "uuid"], ["approved_at", "timestamptz"], ["created_at", "timestamptz"], ["updated_at", "timestamptz"], ["type_key", "text"], ["billable_minutes", "int"]],
    entries.map((e) => { const s = entStatus(e); const decided = s === "approved" ? ts(addDays(mondayOf(e.date), 8), 13) : null; return [e.id, e.user, e.date, e.min, e.client, e.task, e.desc, e.billable, s, s === "approved" ? adminId : null, decided, ts(e.date, 21), ts(e.date, 21), e.type, e.billMin]; }));
  await bulk(pool, "timesheet_weeks", [["user_id", "uuid"], ["week_start", "date"], ["status", "text"], ["submitted_at", "timestamptz"], ["decided_by", "uuid"], ["decided_at", "timestamptz"], ["reject_reason", "text"], ["paid_at", "timestamptz"]],
    [...weeks.values()].map((x) => {
      const sub = x.state === "draft" ? null : ts(addDays(x.w, 5), 20), dec = x.state === "approved" || x.state === "paid" || x.state === "rejected" ? ts(addDays(x.w, 8), 13) : null;
      return [x.u, x.w, x.state, sub, dec ? adminId : null, dec, x.state === "rejected" ? "Merci de préciser les descriptions et de corriger le client de la journée du mardi." : "", x.state === "paid" ? ts(addDays(x.w, 12), 12) : null];
    }));
  count("entrées de temps", entries.length);
  count("semaines en attente d'approbation", [...weeks.values()].filter((x) => x.state === "submitted").length);

  // Approved weeks turn billable time into work to bill (the app's own function: rates from task, contract, client or firm).
  const approvedIds = entries.filter((e) => entStatus(e) === "approved").map((e) => e.id);
  for (let i = 0; i < approvedIds.length; i += 800) await billTimeEntries(pool, { entryIds: approvedIds.slice(i, i + 800) });

  // ---------------------------------------------------------------- work-to-bill decisions, then invoices
  const decide = async (where: string, params: unknown[]) => pool.query(`update billing_items set status='approved', decided_by=$1, decided_at=(work_date::timestamptz + interval '4 days') where status='pending' and ${where}`, [adminId, ...params]);
  await decide("work_date < $2", [thisMonth]);
  const approveNowClients = compClients.concat(people).filter(() => chance(0.5)).map((c) => c.id);
  await decide("client_id = any($2::uuid[])", [approveNowClients]);
  const exclude = (await pool.query("select id from billing_items where status='approved' and source='time' order by id")).rows.filter(() => chance(0.015)).map((r) => r.id);
  if (exclude.length) await pool.query("update billing_items set status='excluded', excluded_reason='Geste commercial : temps non facturé' where id = any($1::uuid[])", [exclude]);

  const byId = new Map(clients.map((c) => [c.id, c]));
  const itemRows = (await pool.query(
    `select b.*, k.name as contract_name, tk.id as task_id, tk.number as task_number, tk.title as task_title from billing_items b
       left join client_contracts k on k.id = b.contract_id left join timesheet_entries te on b.source = 'time' and te.id = b.source_id left join tasks tk on tk.id = te.task_id
      where b.status = 'approved' and b.work_date < $1 order by b.work_date, b.client_id`, [thisMonth])).rows;
  const groupsOf = new Map<string, Row[]>();
  for (const r of itemRows) { const k = `${String(r.work_date).slice(0, 7)}|${r.client_id}`; groupsOf.set(k, [...(groupsOf.get(k) ?? []), r]); }
  interface Inv { id: string; number: string; client: Client; status: string; issue: string; due: string; total: number; paid: number; lines: { description: string; quantity: number; unitPrice: number; taxable: boolean; amount: number; kind: string }[] }
  const invoices: Inv[] = [];
  const toItem = (r: Row): ItemForLine => ({ id: r.id, source: r.source, description: r.description, quantity: Number(r.quantity), unitPrice: Number(r.unit_price), taxable: r.taxable !== false, workDate: r.work_date, contractName: r.contract_name, taskId: r.task_id, taskNumber: r.task_number, taskTitle: r.task_title });
  const method = () => pick(["interac", "interac", "eft", "cheque", "card"]);
  for (const key of [...groupsOf.keys()].sort()) {
    const [month, clientId] = key.split("|") as [string, string];
    const c = byId.get(clientId)!;
    if (month === lastMonth.slice(0, 7) && chance(0.4)) continue; // last month's work not yet invoiced: stays approved, ready to bill
    const rows = groupsOf.get(key)!;
    const built = buildInvoiceLines(rows.map(toItem));
    const calc = computeWithAdminFee(built.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, taxable: l.taxable })), rates, c.feeOn ? FEE_PERCENT : null);
    let issue = addDays(addMonthsISO(`${month}-01`, 1), int(1, 8));
    if (issue > today) issue = today;
    const due = addDays(issue, c.terms);
    const age = Math.round((parseISODate(today).getTime() - parseISODate(issue).getTime()) / 86_400_000);
    const r = rnd();
    let status = "sent", payment: number | null = null, paidOn = "";
    const paidFull = age > 60 ? r < 0.93 : age > 30 ? r < 0.55 : r < 0.25;
    if (age < 12 && r > 0.65) status = "draft";
    else if (paidFull) { status = "paid"; payment = Math.round(calc.total * 100); paidOn = addDays(issue, int(4, c.terms + 12)); if (paidOn > today) paidOn = today; }
    else if (age > 20 && chance(0.12)) payment = Math.round(calc.total * 100 * (0.4 + rnd() * 0.3));
    const number = await allocateNumber(pool, "invoice", "F-", 5);
    const inv = await pool.query(
      `insert into invoices (number, client_id, status, issue_date, due_date, due_manual, notes, subtotal, gst, qst, total, sent_at, emailed_at, paid_at, created_by, created_at, po_number, admin_fee_applies)
       values ($1,$2,$3,$4,$5,false,'',$6,$7,$8,$9,$10,$10,$11,$12,$13,$14,$15) returning id`,
      [number, c.id, status, issue, due, calc.subtotal, calc.gst, calc.qst, calc.total, status === "draft" ? null : ts(issue), status === "paid" ? ts(paidOn, 16) : null, staff.kar, ts(issue, 14), c.comp?.portal ? `BC-${yearNow}-${int(100, 480)}` : "", c.feeOn]);
    const invoiceId = inv.rows[0].id as string;
    const stored: Inv["lines"] = [];
    for (const [i, l] of built.entries()) {
      const cl = calc.lines[i]!;
      const ins = await pool.query("insert into invoice_lines (invoice_id, position, description, quantity, unit_price, taxable, amount, billing_item_id, kind, unit) values ($1,$2,$3,$4,$5,$6,$7,$8,'normal',$9) returning id", [invoiceId, i, l.description, cl.quantity, cl.unitPrice, cl.taxable, cl.amount, l.billingItemIds.length === 1 ? l.billingItemIds[0] : null, l.unit ?? ""]);
      await pool.query("insert into invoice_line_items (line_id, billing_item_id) select $1, unnest($2::uuid[]) on conflict do nothing", [ins.rows[0].id, l.billingItemIds]);
      stored.push({ description: l.description, quantity: cl.quantity, unitPrice: cl.unitPrice, taxable: cl.taxable, amount: cl.amount, kind: "normal" });
    }
    if (calc.feeLine) {
      await pool.query("insert into invoice_lines (invoice_id, position, description, quantity, unit_price, taxable, amount, kind) values ($1,$2,$3,1,$4,true,$4,'admin_fee')", [invoiceId, built.length, adminFeeDescription(FEE_PERCENT), calc.fee]);
      stored.push({ description: adminFeeDescription(FEE_PERCENT), quantity: 1, unitPrice: calc.fee, taxable: true, amount: calc.fee, kind: "admin_fee" });
    }
    await pool.query("update billing_items set status='invoiced', invoice_id=$2, decided_at=$3 where id = any($1::uuid[])", [rows.map((x) => x.id), invoiceId, ts(addDays(issue, -1), 12)]);
    if (payment) await pool.query("insert into invoice_payments (invoice_id, paid_on, amount_cents, method, reference, created_by, created_at) values ($1,$2,$3,$4,$5,$6,$7)", [invoiceId, paidOn || addDays(issue, int(10, 20)), payment, method(), `REF-${int(1000, 9999)}`, staff.kar, ts(paidOn || issue, 16)]);
    invoices.push({ id: invoiceId, number, client: c, status: status === "sent" && payment ? "partial" : status, issue, due, total: calc.total, paid: payment ?? 0, lines: stored });
    count("factures");
  }
  count("factures payées", invoices.filter((i) => i.status === "paid").length);
  count("factures en retard", invoices.filter((i) => (i.status === "sent" || i.status === "partial") && i.due < today).length);
  count("factures brouillon", invoices.filter((i) => i.status === "draft").length);
  count("factures avec frais admin", invoices.filter((i) => i.lines.some((l) => l.kind === "admin_fee")).length);

  // ---------------------------------------------------------------- credit notes
  const makeCredit = async (inv: Inv | null, client: Client, lines: { description: string; quantity: number; unitPrice: number; taxable: boolean }[], status: "issued" | "draft" | "void", reason: string, daysAgo: number) => {
    const calc = computeInvoice(lines, rates);
    const issue = addDays(today, -daysAgo);
    const number = await allocateNumber(pool, "credit", "NC-", 5);
    const r = await pool.query(
      `insert into credit_notes (number, client_id, invoice_id, status, issue_date, reason, subtotal, gst, qst, total, issued_at, voided_at, created_by, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
      [number, client.id, inv?.id ?? null, status, issue, reason, calc.subtotal, calc.gst, calc.qst, calc.total, status === "draft" ? null : ts(issue), status === "void" ? ts(issue, 17) : null, adminId, ts(issue, 11)]);
    for (const [i, l] of calc.lines.entries()) await pool.query("insert into credit_note_lines (credit_note_id, position, description, quantity, unit_price, taxable, amount) values ($1,$2,$3,$4,$5,$6,$7)", [r.rows[0].id, i, lines[i]!.description, l.quantity, l.unitPrice, l.taxable, l.amount]);
    if (status === "issued" && inv) {
      const cents = Math.round(calc.total * 100), balance = Math.round(inv.total * 100) - Math.round(inv.paid * 100);
      await pool.query("insert into invoice_payments (invoice_id, paid_on, amount_cents, method, reference, note, created_by, credit_note_id) values ($1,$2,$3,'credit_note',$4,'credit note',$5,$6)", [inv.id, issue, Math.min(cents, balance), number, adminId, r.rows[0].id]);
      inv.paid += Math.min(cents, balance) / 100;
      if (cents >= balance) { await pool.query("update invoices set status='paid', paid_at=$2 where id=$1", [inv.id, ts(issue)]); inv.status = "paid"; }
    }
    count("notes de crédit");
  };
  const ageOf = (i: Inv) => Math.round((parseISODate(today).getTime() - parseISODate(i.issue).getTime()) / 86_400_000);
  const open = invoices.filter((i) => i.status === "sent" && i.paid === 0 && i.total > 200);
  const takeOpen = () => open.shift();
  const a = takeOpen(), b = takeOpen(), c3 = takeOpen(), d = takeOpen(), e = takeOpen();
  if (a) await makeCredit(a, a.client, fullCreditLines(a.lines.map((l, i) => ({ id: String(i), ...l }))), "issued", "Facture annulée : erreur de client, refacturée séparément.", Math.max(0, ageOf(a) - 3));
  if (b) await makeCredit(b, b.client, [{ description: "Ajustement : heures facturées en double", quantity: 2.5, unitPrice: 125, taxable: true }], "issued", "Heures en double sur la facture.", Math.min(14, ageOf(b)));
  if (c3) await makeCredit(c3, c3.client, [{ description: "Rabais commercial (retard de livraison)", quantity: 1, unitPrice: 150, taxable: true }], "issued", "Geste commercial.", Math.min(9, ageOf(c3)));
  if (d) await makeCredit(d, d.client, [{ description: "Correction du taux horaire convenu", quantity: 4, unitPrice: 20, taxable: true }], "draft", "Taux horaire à corriger, en attente d'approbation.", Math.min(2, ageOf(d)));
  if (e) await makeCredit(e, e.client, [{ description: "Rabais de fidélité", quantity: 1, unitPrice: 75, taxable: true }], "void", "Annulée : remplacée par un autre rabais.", Math.min(20, ageOf(e)));
  const lem = compClients[0]!;
  await makeCredit(null, lem, [{ description: "Crédit pour trop-perçu (acompte de fin d'année)", quantity: 1, unitPrice: 420, taxable: false }], "issued", "Crédit disponible à appliquer sur la prochaine facture.", 6);

  // ---------------------------------------------------------------- client portal: "Saisie et Approbation"
  const portalUser = (await pool.query("insert into users (kind, client_id, email, name, password_hash, must_change_password, bill_role, phone, locale) values ('client',$1,'client@demo.test','Sylvain Lemay',$2,false,'approver',$3,'fr') returning id", [lem.id, hash, "819 555-0150"])).rows[0].id as string;
  await pool.query("insert into user_groups values ($1,$2)", [portalUser, groups.get("client-portal")]);
  await addContact(lem, "Sylvain Lemay", "client@demo.test", "Président", true, portalUser);
  await pool.query("insert into client_bill_settings (client_id, enabled, auto_approve_below, second_approval_above, allow_self_approval, authorize_payment, notify_mode, staff_notify_email) values ($1,true,0,null,true,true,'immediate',$2)", [lem.id, STAFF[4]!.email]);
  const centres = new Map<string, string>(), accounts = new Map<string, string>();
  for (const [i, [code, name]] of BILL_CENTRES.entries()) centres.set(code, (await pool.query("insert into bill_centres (client_id, code, name, sort) values ($1,$2,$3,$4) returning id", [lem.id, code, name, i])).rows[0].id);
  for (const [number, description] of BILL_ACCOUNTS) accounts.set(number, (await pool.query("insert into bill_accounts (client_id, number, description) values ($1,$2,$3) returning id", [lem.id, number, description])).rows[0].id);
  for (const [cc, cid] of centres) for (const [an, aid] of accounts) if (cc !== "ADM" || Number(an) >= 6000) await pool.query("insert into bill_centre_accounts (centre_id, account_id) values ($1,$2)", [cid, aid]);

  const pdf = (vendor: string, number: string, date: string, sub: number, gst: number, qst: number, total: number) => new Promise<Buffer>((resolve) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 56 });
    const chunks: Buffer[] = [];
    doc.on("data", (x: Buffer) => chunks.push(x));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    const m = (n: number) => `${(n / 100).toFixed(2).replace(".", ",")} $`;
    doc.fontSize(20).text(vendor).moveDown(0.3).fontSize(10).text("Facture fictive de démonstration").moveDown(1.2);
    doc.fontSize(12).text(`Facture n° ${number}`).text(`Date : ${frDate(date)}`).text("Client : Construction Lemay & Fils inc.").moveDown(1);
    doc.text(`Sous-total : ${m(sub)}`).text(`TPS (5 %) : ${m(gst)}`).text(`TVQ (9,975 %) : ${m(qst)}`).fontSize(14).text(`Total : ${m(total)}`);
    doc.end();
  });
  const flows = ["filed", "filed", "filed", "filed", "filed", "refused", "filed", "approved", "processing", "approved", "to_fix", "refused", "returned", "approved", "submitted", "submitted", "submitted", "submitted", "draft"];
  const clientActor: Actor = { id: portalUser, name: "Sylvain Lemay", email: "client@demo.test", role: "approver", ip: "198.51.100.23", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36", mfa: false };
  const staffActor: Actor = { id: staff.kar!, name: STAFF[4]!.name, email: STAFF[4]!.email, role: "staff", ip: "198.51.100.40", userAgent: clientActor.userAgent, mfa: false };
  const event = async (db: Parameters<typeof billSnapshot>[0], billId: string, action: string, actor: Actor, at: Date, extra: { comment?: string; confirmation?: string } = {}) => {
    const prev = (await db.query("select hash from bill_events where bill_id = $1 order by id desc limit 1", [billId])).rows[0]?.hash ?? GENESIS_HASH;
    const f: EventFields = { billId, at: at.toISOString(), userId: actor.id, userName: actor.name, userEmail: actor.email, role: actor.role, action, comment: extra.comment ?? null, ip: actor.ip, userAgent: actor.userAgent, device: deviceLabel(actor.userAgent), mfa: actor.mfa, snapshot: await billSnapshot(db, billId), confirmation: extra.confirmation ?? null };
    await db.query(
      `insert into bill_events (bill_id, at, user_id, user_name, user_email, role, action, comment, ip, user_agent, device, mfa, snapshot, confirmation, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16)`,
      [billId, f.at, f.userId, f.userName, f.userEmail, f.role, f.action, f.comment, f.ip, f.userAgent, f.device, f.mfa, JSON.stringify(f.snapshot), f.confirmation, prev, eventHash(prev, f)]);
  };
  for (const [i, flow] of flows.entries()) {
    const prof = BILL_VENDOR_PROFILES[i % BILL_VENDOR_PROFILES.length]!, vendor = prof.name, subject = prof.subjects[Math.floor(i / BILL_VENDOR_PROFILES.length) % prof.subjects.length]!;
    const billDate = addDays(today, -Math.round(78 - i * 4.1));
    const sub = int(prof.min, prof.max), gst = Math.round(sub * 0.05), qst = Math.round(sub * 0.09975), total = sub + gst + qst;
    const number = `${pick(["A", "B", "FC", "INV"])}-${int(10000, 99999)}`;
    const at = (n: number, h = 10) => new Date(`${addDays(billDate, n) > today ? today : addDays(billDate, n)}T${String(h).padStart(2, "0")}:${String(int(0, 59)).padStart(2, "0")}:00.000Z`);
    await inTx(pool, async (db) => {
      const full = flow !== "draft";
      const b = (await db.query(
        `insert into bills (client_id, title, vendor, number, bill_date, total_cents, gst_cents, qst_cents, payment_mode, note, created_by, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) returning id`,
        [lem.id, `${prof.category} : ${subject}`, vendor, full || chance(0.5) ? number : null, billDate, full ? total : null, full ? gst : null, full ? qst : null, full ? pick(["to_pay", "to_pay", "paid", "credit_card"]) : null, chance(0.3) ? "Livraison au chantier, signée par le contremaître." : null, portalUser, at(1, 9)])).rows[0].id as string;
      await event(db, b, "create", clientActor, at(1, 9));
      if (!full) return;
      const bytes = await pdf(vendor, number, billDate, sub, gst, qst, total);
      await db.query("insert into bill_files (bill_id, name, mime, size, sha256, data_b64, created_by, created_at) values ($1,$2,'application/pdf',$3,$4,$5,$6,$7)", [b, `${slug(vendor)}-${number}.pdf`, bytes.length, sha256Hex(bytes), bytes.toString("base64"), portalUser, at(1, 9)]);
      await event(db, b, "file_add", clientActor, at(1, 9), { comment: `${slug(vendor)}-${number}.pdf` });
      const centreSets = ["CH-2601", "CH-2602", "CH-2603"] as const;
      const a1 = prof.account, a2 = prof.account;
      const adm = a1 === "6010" || a1 === "6020" || a1 === "6030";
      const c1 = adm ? "ADM" : centreSets[i % 3]!, c2 = adm ? "ADM" : centreSets[(i + 1) % 3]!;
      const part = Math.round(total * 0.6);
      await db.query("insert into bill_lines (bill_id, centre_id, account_id, amount_cents, sort) values ($1,$2,$3,$4,0), ($1,$5,$6,$7,1)", [b, centres.get(c1), accounts.get(a1), part, centres.get(c2), accounts.get(a2), total - part]);
      await event(db, b, "lines", clientActor, at(1, 10));
      await db.query("update bills set status='submitted', submitted_at=$2, updated_at=$2 where id=$1", [b, at(2, 11)]);
      await event(db, b, "submit", clientActor, at(2, 11));
      if (flow === "submitted") return;
      if (flow === "refused" || flow === "returned") {
        const to = flow, when = at(3, 9);
        await db.query("update bills set status=$2, updated_at=$3 where id=$1", [b, to, when]);
        await event(db, b, flow === "refused" ? "refuse" : "return", clientActor, when, { comment: flow === "refused" ? "Cette facture ne concerne pas notre chantier : à contester auprès du fournisseur." : "Merci de préciser la répartition par chantier avant la nouvelle soumission." });
        return;
      }
      const when = at(3, 14);
      await db.query("update bills set status='approved', approved_by=$2, approved_at=$3, updated_at=$3 where id=$1", [b, portalUser, when]);
      await event(db, b, "approve", clientActor, when, { confirmation: confirmationText({ totalCents: total, authorizePayment: true, firm: FIRM.name }) });
      if (flow === "approved") return;
      const t2 = at(4, 9);
      await db.query("update bills set status='processing', updated_at=$2 where id=$1", [b, t2]);
      await event(db, b, "processing", staffActor, t2);
      if (flow === "processing") return;
      if (flow === "to_fix") {
        const t3 = at(5, 10);
        await db.query("update bills set status='to_fix', staff_message=$2, approved_by=null, second_approved_by=null, updated_at=$3 where id=$1", [b, "Le numéro de facture est illisible sur le PDF : pouvez-vous le confirmer?", t3]);
        await event(db, b, "to_fix", staffActor, t3, { comment: "Le numéro de facture est illisible sur le PDF : pouvez-vous le confirmer?" });
        return;
      }
      const t3 = at(5, 15);
      await db.query("update bills set status='filed', updated_at=$2 where id=$1", [b, t3]);
      await event(db, b, "filed", staffActor, t3);
    });
    count("factures fournisseurs");
  }

  // ---------------------------------------------------------------- knowledge base, procedures, message board
  await pool.query("insert into kb_articles (title, category, body, author_id) values ($1,$2,$3,$4), ($5,$6,$7,$4)", [
    "Calendrier des échéances fiscales", "Fiscalité", "Dates clés : TPS/TVQ (mensuelle, trimestrielle ou annuelle), acomptes provisionnels, T2 et CO-17 (6 mois après la fin d'exercice), T1 et TP-1 (30 avril, 15 juin pour les travailleurs autonomes), T4 et RL-1 (fin février).", adminId,
    "Plan comptable standard PME", "Tenue de livres", "Plan comptable de départ, règles de classement des dépenses et seuils de capitalisation utilisés au cabinet. Document fictif de démonstration."]);
  for (const [title, steps] of [
    ["Ouverture d'un dossier client", ["Valider l'identité et les numéros d'entreprise", "Signer la lettre de mission", "Créer le dossier de documents", "Planifier la première rencontre"]],
    ["Revue d'une déclaration avant transmission", ["Concordance avec les états financiers", "Contrôle des crédits et des reports", "Revue de l'associée", "Transmission électronique et accusé de réception"]],
  ] as [string, string[]][]) {
    const p = await pool.query("insert into procedures (title, status, author_id) values ($1,'published',$2) returning id", [title, adminId]);
    for (const [i, t] of steps.entries()) await pool.query("insert into procedure_steps (procedure_id, position, title) values ($1,$2,$3)", [p.rows[0].id, i, t]);
  }
  await pool.query("insert into messages (title, body, author_id, audience, pinned) values ($1,$2,$3,'all',true), ($4,$5,$3,'selected',false)", [
    "Bienvenue dans la démo de Hexa", "Ceci est un environnement de démonstration : toutes les données sont fictives et se réinitialisent régulièrement.", adminId,
    "Rappel : approbation des feuilles de temps", "Les feuilles de temps de la semaine dernière doivent être soumises avant mardi midi."]);

  console.log(`[seed] demo "${FIRM.name}": ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`);
}
