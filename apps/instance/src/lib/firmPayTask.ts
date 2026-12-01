import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { config } from "../config.ts";
import { invoicePdf } from "./documentPdf.ts";
import { frDay, notify } from "./dueSoon.ts";
import { setAssignees } from "./taskAssignees.ts";

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const money = (n: number) => `${n.toFixed(2).replace(".", ",")} $`;

/**
 * A client flagged "invoices paid by the firm": the first time one of its invoices goes out, the client's resource person gets a
 * task "Pay invoice N" (due on the invoice's due date, with the PDF attached) and an in-portal notification. Once per invoice
 * (the invoice keeps the task id). The caller never waits on a failure here: it only logs it.
 * Who: the client's resource person (active staff), else the person who sent the invoice.
 */
export async function onInvoiceSent(invoiceId: string, userId: string | null): Promise<void> {
  const inv = (await pool.query(
    `select i.id, i.number, i.total, i.due_date::text as due_date, i.client_id, i.firm_pay_task_id, cl.name as client_name, cl.invoices_paid_by_firm
       from invoices i join clients cl on cl.id = i.client_id where i.id = $1`, [invoiceId])).rows[0];
  if (!inv || !inv.invoices_paid_by_firm || inv.firm_pay_task_id) return;
  const who = (await pool.query(
    `select coalesce(
       (select ct.resource_id from client_tracking ct join users u on u.id = ct.resource_id and u.kind = 'staff' and u.active where ct.client_id = $1),
       (select u.id from users u where u.id = $2 and u.kind = 'staff' and u.active)) as id`, [inv.client_id, userId])).rows[0]?.id as string | undefined;
  if (!who) { console.error("[firm-pay] nobody to give the payment task to", inv.number); return; }
  const pdf = await invoicePdf(invoiceId).catch((e) => { console.error("[firm-pay] pdf", e); return null; });
  const link = `${config.publicUrl || ""}/accounting/invoices?open=${inv.id}`;
  const title = `Payer la facture ${inv.number} – ${inv.client_name}`.slice(0, 200);
  const description = `Facture ${inv.number} à payer pour ${inv.client_name}.\nMontant : ${money(Number(inv.total))}\nÉchéance : ${inv.due_date}\nFacture dans Hexa : ${link}\nLe PDF de la facture est en pièce jointe de cette tâche.`;
  const db = await pool.connect();
  let taskId = "";
  try {
    await db.query("begin");
    const t = await db.query(
      `insert into tasks (title, description, status, priority, created_by, client_id, due_date, visibility, tags) values ($1,$2,'todo','normal',$3,$4,$5,'team',$6::text[]) returning id`,
      [title, description, userId, inv.client_id, inv.due_date, ["paiement-cabinet"]]);
    taskId = t.rows[0].id;
    // Once per invoice: whoever claims the slot makes the task; a concurrent second send finds it taken and rolls back.
    const claim = await db.query("update invoices set firm_pay_task_id = $2 where id = $1 and firm_pay_task_id is null returning id", [invoiceId, taskId]);
    if (!claim.rowCount) { await db.query("rollback"); return; }
    await setAssignees(db, taskId, [who]);
    if (pdf && pdf.buffer.length <= MAX_PDF_BYTES) {
      await db.query("insert into task_files (task_id, name, content_type, size, data_b64, created_by) values ($1,$2,'application/pdf',$3,$4,$5)", [taskId, pdf.filename, pdf.buffer.length, pdf.buffer.toString("base64"), userId]);
    }
    await db.query("commit");
  } catch (e) {
    await db.query("rollback").catch(() => {});
    throw e;
  } finally { db.release(); }
  await notify({ userId: who, kind: "invoice_to_pay", title: `Facture à payer : ${inv.number}`, body: `${inv.client_name} · ${money(Number(inv.total))} · échéance ${frDay(inv.due_date instanceof Date ? inv.due_date.toISOString().slice(0, 10) : String(inv.due_date ?? "").slice(0, 10))}`, link: `/tasks?open=${taskId}`, taskId, clientId: inv.client_id, dedupeKey: `paybyfirm:${invoiceId}` });
  await audit("invoice.firm_pay_task", { userId, target: inv.number, detail: { taskId, assignee: who } });
}
