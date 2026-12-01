import { pool } from "../db.ts";
import { renderTemplate, templateDef, type Locale, type Rendered, type TemplateKey, type TemplateText } from "./emailTemplateCore.ts";

/** The text used for a template: the firm's saved version if there is one, else the built-in default. */
export async function templateText(key: TemplateKey, locale: Locale): Promise<TemplateText> {
  const row = (await pool.query("select subject, body from email_templates where key = $1 and locale = $2", [key, locale])).rows[0];
  return row ? { subject: row.subject, body: row.body } : templateDef(key)!.defaults[locale];
}

export async function renderSaved(key: TemplateKey, locale: Locale, vars: Record<string, string>): Promise<Rendered> {
  let tpl = await templateText(key, locale);
  // A note typed by the sender is never lost, even when the firm's text has no {{note}}.
  if (vars.note && !/\{\{\s*note\s*\}\}/.test(tpl.body)) tpl = { ...tpl, body: `${tpl.body}\n\n{{note}}` };
  return renderTemplate(templateDef(key)!, tpl, vars, locale);
}
