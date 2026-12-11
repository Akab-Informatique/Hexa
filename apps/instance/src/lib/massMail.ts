import { config } from "../config.ts";
import { pool } from "../db.ts";
import * as license from "../license.ts";
import { audit } from "../auth/access.ts";
import { sendMail, mailReady } from "./mail.ts";
import { senderOptions } from "./mailSender.ts";
import { ServiceError } from "./services.ts";
import { settings as accountingSettings } from "../routes/accounting.ts";
import { batches, buildMassMail, pickEmail, normalizeFilters, selectRecipients, signUnsubscribe, unsubscribeHeaders, type Candidate, type MassFilters, type Selection } from "./massMailCore.ts";

// Mass email to clients: recipient selection from the database, and the background sender (batches of 50, a pause between
// batches, one individual message per recipient, one status per address).

export const BATCH_SIZE = 50;
const PAUSE_MS = () => Number(process.env.MASS_MAIL_PAUSE_MS ?? 2000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function loadCandidates(filters: MassFilters): Promise<Candidate[]> {
  const wantTasks = Boolean(filters.taskTypes?.length);
  const r = await pool.query(
    `select c.id, c.name, c.status, c.client_type, c.class_key, c.mass_mail_opt_out_at is not null as opted_out, c.billing_email, c.email,
            (select k.email from client_contacts k where k.client_id = c.id and k.is_primary and k.email <> '' limit 1) as primary_email
            ${wantTasks ? ", (select coalesce(array_agg(distinct t.task_type), '{}') from tasks t where t.client_id = c.id) as task_types" : ""}
       from clients c where c.status = 'active'`);
  return r.rows.map((x) => ({
    id: x.id, name: x.name, status: x.status, clientType: x.client_type, classKey: x.class_key, optedOut: x.opted_out,
    primaryEmail: x.primary_email, billingEmail: x.billing_email, email: x.email, taskTypes: wantTasks ? (x.task_types as string[]) : undefined,
  }));
}

/** Clients (other than this one) that are written to at the same address. Only a count leaves this module: the public page never shows names. */
export async function sharingAddress(clientId: string): Promise<{ me: Candidate | null; others: Candidate[] }> {
  const all = await loadCandidates({});
  const me = all.find((c) => c.id.toLowerCase() === clientId.toLowerCase()) ?? null;
  const addr = me ? pickEmail(me)?.toLowerCase() : null;
  return { me, others: addr ? all.filter((c) => c.id !== me!.id && pickEmail(c)?.toLowerCase() === addr) : [] };
}

export async function selectFor(filters: MassFilters): Promise<Selection> {
  return selectRecipients(await loadCandidates(filters), normalizeFilters(filters));
}

export const unsubscribeUrl = (clientId: string) => `${config.publicUrl}/desabonnement/${signUnsubscribe(clientId, config.appSecret)}`;

/** Firm name and mailing address shown in every footer (the law requires a postal address). */
export async function firmIdentity(): Promise<{ firmName: string; firmAddress: string }> {
  const s = await accountingSettings();
  return { firmName: s.legalName.trim() || license.current().branding.appName, firmAddress: s.firmAddress.trim() };
}

let running = false;

/** Sends every queued (or interrupted) mailing. One run at a time in this process; a restart picks up what is left. */
export async function massMailTick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const m = (await pool.query("select id from mass_mailings where status in ('queued','sending') order by created_at limit 1")).rows[0];
      if (!m) return;
      await runMailing(m.id as string);
    }
  } finally { running = false; }
}

async function finish(id: string, status: "done" | "failed") {
  const c = (await pool.query("select count(*) filter (where status='sent')::int as s, count(*) filter (where status='failed')::int as f, count(*) filter (where status='skipped')::int as k from mass_mailing_recipients where mailing_id = $1", [id])).rows[0];
  await pool.query("update mass_mailings set status = $2, sent_count = $3, failed_count = $4, skipped_count = $5, finished_at = now() where id = $1", [id, status, c.s, c.f, c.k]);
}

async function runMailing(id: string): Promise<void> {
  await pool.query("update mass_mailings set status = 'sending' where id = $1", [id]);
  const m = (await pool.query("select subject, body, attachment_name, attachment_type, attachment_b64 from mass_mailings where id = $1", [id])).rows[0];
  const { firmName, firmAddress } = await firmIdentity();
  if (!(await mailReady())) {
    await pool.query("update mass_mailing_recipients set status = 'failed', error = 'mailjet_not_configured' where mailing_id = $1 and status = 'pending'", [id]);
    return finish(id, "failed");
  }
  const sender = await senderOptions(false);
  const attachments = m.attachment_b64 ? [{ filename: m.attachment_name as string, contentType: m.attachment_type as string, base64: m.attachment_b64 as string }] : undefined;
  const pending = (await pool.query("select id, client_id, email, client_name from mass_mailing_recipients where mailing_id = $1 and status = 'pending' order by client_name, id", [id])).rows;
  const groups = batches(pending, BATCH_SIZE);
  for (let g = 0; g < groups.length; g++) {
    if (g > 0) await sleep(PAUSE_MS());
    for (const r of groups[g]!) {
      // A client who unsubscribed after the preview is left out (checked right before each message).
      const still = r.client_id ? (await pool.query("select mass_mail_opt_out_at is not null as out from clients where id = $1", [r.client_id])).rows[0] : null;
      if (!still || still.out) { await pool.query("update mass_mailing_recipients set status = 'skipped', error = $2 where id = $1", [r.id, still ? "opted_out" : "client_deleted"]); continue; }
      const url = unsubscribeUrl(r.client_id);
      const mail = buildMassMail({ subject: m.subject, body: m.body }, { firmName, firmAddress, unsubscribeUrl: url });
      try {
        const res = await sendMail({ to: [{ email: r.email, name: r.client_name }], ...sender, ...mail, headers: unsubscribeHeaders(url), ...(attachments ? { attachments } : {}) });
        if (res.sent > 0) await pool.query("update mass_mailing_recipients set status = 'sent', sent_at = now(), error = null where id = $1", [r.id]);
        else await pool.query("update mass_mailing_recipients set status = 'failed', error = $2 where id = $1", [r.id, (res.failed[0]?.error ?? "failed").slice(0, 300)]);
      } catch (e) {
        if (e instanceof ServiceError && (e.code === "mailjet_refused" || e.code === "mailjet_not_configured")) {
          await pool.query("update mass_mailing_recipients set status = 'failed', error = $2 where mailing_id = $1 and status = 'pending'", [id, e.code]);
          return finish(id, "failed");
        }
        await pool.query("update mass_mailing_recipients set status = 'failed', error = $2 where id = $1", [r.id, String((e as Error).message ?? e).slice(0, 300)]);
      }
    }
    await pool.query("update mass_mailings set sent_count = (select count(*) from mass_mailing_recipients where mailing_id = $1 and status = 'sent') where id = $1", [id]);
  }
  const sent = (await pool.query("select count(*)::int as n from mass_mailing_recipients where mailing_id = $1 and status = 'sent'", [id])).rows[0].n as number;
  await finish(id, sent === 0 && pending.length > 0 ? "failed" : "done");
  await audit("mass_mailing.finished", { target: id, detail: { sent } });
}
