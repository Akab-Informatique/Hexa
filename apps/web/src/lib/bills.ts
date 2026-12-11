import { ApiError, api, sharedText } from "./api";

export type BillStatus = "draft" | "submitted" | "returned" | "refused" | "awaiting_second" | "approved" | "processing" | "filed" | "to_fix";
export const STATUSES: BillStatus[] = ["draft", "submitted", "returned", "refused", "awaiting_second", "approved", "processing", "filed", "to_fix"];
type L = (fr: string, en: string) => string;
type Tone = "ok" | "warn" | "off" | "danger" | undefined;

export const statusLabel = (s: string, l: L): string => ({
  draft: l("Brouillon", "Draft"), submitted: l("À approuver", "To approve"), returned: l("Retournée", "Returned"), refused: l("Refusée", "Refused"),
  awaiting_second: l("En attente de la 2e approbation", "Awaiting second approval"), approved: l("Approuvée – envoyée à A Bezeau", "Approved – sent to the firm"),
  processing: l("En traitement", "Processing"), filed: l("Classée", "Filed"), to_fix: l("À corriger", "To fix"),
} as Record<string, string>)[s] ?? s;
export const statusTone = (s: string): Tone => ({ draft: "off", submitted: "warn", returned: "warn", refused: "danger", awaiting_second: "warn", approved: "ok", processing: "ok", filed: "ok", to_fix: "danger" } as Record<string, Tone>)[s];

export const paymentLabel = (m: string | null | undefined, l: L) => (m === "to_pay" ? l("À payer", "To pay") : m === "paid" ? l("Déjà payée", "Already paid") : m === "credit_card" ? l("Carte de crédit", "Credit card") : "—");

export const actionLabel = (a: string, l: L): string => ({
  create: l("Création", "Created"), update: l("Modification", "Edited"), file_add: l("Pièce jointe ajoutée", "Attachment added"), file_remove: l("Pièce jointe retirée", "Attachment removed"),
  lines: l("Répartition enregistrée", "Allocation saved"), submit: l("Envoyée pour approbation", "Sent for approval"), auto_approve: l("Approbation automatique", "Automatic approval"),
  approve: l("Approuvée", "Approved"), approve_first: l("Première approbation", "First approval"), refuse: l("Refusée", "Refused"), return: l("Retournée à la saisie", "Returned to entry"),
  processing: l("Mise en traitement", "Set to processing"), filed: l("Classée", "Filed"), to_fix: l("À corriger", "Sent back to fix"), sharepoint_retry: l("Nouvel essai SharePoint", "SharePoint retry"),
} as Record<string, string>)[a] ?? a;

export const roleLabel = (r: string, l: L) => (r === "entry" ? l("Saisie", "Entry") : r === "approver" ? l("Approbation", "Approver") : r === "staff" ? l("Équipe", "Staff") : r);

const ERR: Record<string, [string, string]> = {
  mfa_required: ["La double authentification est requise pour approuver. Connectez-vous avec votre code d'authentification (application) puis réessayez.", "Two-factor authentication is required to approve. Sign in with your authenticator code and try again."],
  vendor_required: ["Fournisseur requis.", "Vendor required."], number_required: ["Numéro de facture requis.", "Bill number required."], date_required: ["Date requise.", "Date required."], total_required: ["Total requis.", "Total required."],
  file_required: ["Au moins une pièce jointe est requise.", "At least one attachment is required."], lines_required: ["Ajoutez au moins une ligne de répartition.", "Add at least one allocation line."],
  line_centre_required: ["Chaque ligne doit avoir un centre.", "Every line needs a centre."], line_account_required: ["Chaque ligne doit avoir un poste.", "Every line needs an account."],
  line_account_not_allowed: ["Un poste choisi n'est pas permis pour son centre.", "An account is not allowed for its centre."], line_amount_invalid: ["Montant de ligne invalide.", "Invalid line amount."],
  lines_sum_mismatch: ["La somme des lignes doit égaler le total de la facture.", "The lines must add up to the bill total."],
  self_approval_forbidden: ["Vous ne pouvez pas approuver une facture que vous avez déposée.", "You cannot approve a bill you deposited."],
  second_approver_must_differ: ["La deuxième approbation doit venir d'une autre personne.", "The second approval must come from a different person."],
  not_editable: ["Cette facture ne peut plus être modifiée.", "This bill can no longer be edited."], invalid_status: ["Action impossible dans l'état actuel de la facture.", "Not possible in the bill's current state."],
  too_many_files: ["Maximum 10 pièces jointes.", "Maximum 10 attachments."], file_too_large: ["Fichier trop volumineux (15 Mo max).", "File too large (15 MB max)."], file_type_refused: ["Format refusé : PDF, JPG ou PNG seulement.", "Format refused: PDF, JPG or PNG only."],
  empty_file: ["Fichier vide.", "Empty file."], forbidden: ["Accès refusé (la fonction n'est peut-être pas activée pour votre organisation).", "Access denied (the feature may not be enabled for your organization)."],
  already_exists: ["Existe déjà.", "Already exists."], not_found: ["Introuvable.", "Not found."], unknown_centre_or_account: ["Centre ou poste inconnu.", "Unknown centre or account."],
};
/** A readable message for an API error; validation lists are expanded. */
export function billErr(e: unknown, l: L): string {
  if (!(e instanceof ApiError)) return l("Une erreur est survenue.", "Something went wrong.");
  const b = e.body as { error?: string; errors?: string[] } | null;
  const one = (c: string) => (ERR[c] ? l(...ERR[c]!) : sharedText(c, l));
  if (b?.errors?.length) return b.errors.map(one).join(" ");
  return e.code === "validation" ? e.message : one(e.code);
}

/** "1 234,56" / "1234.56" -> cents (null when empty or invalid). */
export function toCents(s: string): number | null {
  const t = s.replace(/[\s$]/g, "").replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}
export const fromCents = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2));

export async function uploadRaw(url: string, f: File | Blob, name: string): Promise<unknown> {
  const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream", "x-hexa-upload": "1", "x-file-name": encodeURIComponent(name) }, body: f });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
export { api };

export const fmtStamp = (s: string, loc: string) => new Date(s).toLocaleString(loc, { dateStyle: "medium", timeStyle: "medium" });
