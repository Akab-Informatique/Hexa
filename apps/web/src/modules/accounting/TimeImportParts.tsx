import { useId, useMemo, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import type { ClientOption, ClientTarget, ImportRow, RowIssue } from "@hexa/shared/timeImport";
import { fmtDate, useL, useLocale } from "../../lib/l";
import { Chip } from "../../components/kit";

export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function useHours() {
  const loc = useLocale();
  return (n: number) => `${n.toLocaleString(loc, { maximumFractionDigits: 2 })} h`;
}

export function useClientType() {
  const l = useL();
  return (t: ClientOption["clientType"]) => (t === "business" ? l("Compagnie", "Company") : l("Particulier", "Individual"));
}

export function useIssueText() {
  const l = useL();
  return (i: RowIssue): { title: string; help: string } => ({
    no_hours: { title: l("Aucune heure", "No hours"), help: l("La ligne n'a pas d'heures : elle ne peut pas être importée. Corrigez le fichier Excel et importez-le de nouveau, ou ignorez la ligne.", "The line has no hours: it cannot be imported. Fix the Excel file and import it again, or skip the line.") },
    no_client: { title: l("Aucun client", "No client"), help: l("La ligne n'a pas de client. Corrigez le fichier Excel et importez-le de nouveau, ou ignorez la ligne.", "The line has no client. Fix the Excel file and import it again, or skip the line.") },
    no_employee: { title: l("Aucun employé", "No employee"), help: l("La ligne n'a pas d'employé. Corrigez le fichier Excel et importez-le de nouveau, ou ignorez la ligne.", "The line has no employee. Fix the Excel file and import it again, or skip the line.") },
    bad_date: { title: l("Date illisible", "Unreadable date"), help: l("La date n'est pas lisible. Corrigez le fichier Excel et importez-le de nouveau, ou ignorez la ligne.", "The date cannot be read. Fix the Excel file and import it again, or skip the line.") },
    no_status: { title: l("« Facturation » vide", "Empty “Facturation” cell"), help: l("Le fichier ne dit pas si ce temps a été facturé. Dites-le : « Non facturé » l'envoie à approuver, « Déjà facturé » ne le facturera jamais.", "The file does not say whether this time was billed. Say so: “Unbilled” sends it to approval, “Already billed” will never bill it.") },
    hours_high: { title: l("Plus de 12 h sur une ligne", "More than 12 h on one line"), help: l("Vérifiez que le nombre d'heures est bon.", "Check that the number of hours is right.") },
    duplicate_in_file: { title: l("Doublon dans le fichier", "Duplicate in the file"), help: l("Même date, même employé, même client et mêmes heures qu'une autre ligne. Importez-la seulement si le travail a bien été fait deux fois.", "Same date, employee, client and hours as another line. Import it only if the work was really done twice.") },
    duplicate_in_portal: { title: l("Déjà dans le portail ?", "Already in the portal?"), help: l("Le portail a déjà une entrée de temps avec le même employé, la même date, le même client et la même durée. L'importer pourrait facturer deux fois.", "The portal already has a time entry with the same employee, date, client and duration. Importing it could bill twice.") },
    already_imported: { title: l("Déjà importée", "Already imported"), help: l("Cette ligne vient d'un import précédent : elle est toujours ignorée. Rien à faire.", "This line comes from an earlier import: it is always skipped. Nothing to do.") },
    tax_client_type: { title: l("Impôt personnel sur une compagnie", "Personal tax on a company"), help: l("Un service d'impôt personnel est inscrit pour une compagnie. Vérifiez que c'est le bon client.", "A personal tax service is entered for a company. Check that this is the right client.") },
  })[i];
}

export function RowFacts({ r, showClient = true }: { r: ImportRow; showClient?: boolean }) {
  const l = useL();
  const loc = useLocale();
  const h = useHours();
  return (
    <div className="min-w-0 break-words">
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-sm">
        <span className="text-muted">{l("Ligne", "Row")} {r.row}</span>
        <span>{r.date ? fmtDate(r.date, loc) : l("date illisible", "unreadable date")}</span>
        <span>{r.employee || "—"}</span>
        {showClient && <span className="font-medium">{r.client || "—"}</span>}
        <span className="font-medium">{r.hours === null ? "—" : h(r.hours)}</span>
      </div>
      <p className="text-xs text-muted">{[r.service, r.comment].filter(Boolean).join(" · ")}{r.statusText ? ` · ${l("Facturation", "Facturation")} : ${r.statusText}` : ""}</p>
    </div>
  );
}

/** Renders a long list a few at a time, so a big file stays fluid. */
export function Paged<T>({ items, render, size = 50 }: { items: T[]; render: (item: T) => ReactNode; size?: number }) {
  const l = useL();
  const [n, setN] = useState(size);
  return (
    <>
      {items.slice(0, n).map(render)}
      {items.length > n && <button type="button" className="btn mt-1" onClick={() => setN(n + size)}>{l(`Afficher la suite (${items.length - n} restantes)`, `Show more (${items.length - n} left)`)}</button>}
    </>
  );
}

/** Accent-insensitive client search. The list opens under the field (in the flow, never hidden behind another card). */
export function ClientSearch({ options, label, onPick }: { options: ClientOption[]; label: string; onPick: (id: string) => void }) {
  const l = useL();
  const type = useClientType();
  const id = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const folded = useMemo(() => options.map((o) => ({ o, k: fold(o.name) })), [options]);
  const words = fold(q).split(/\s+/).filter(Boolean);
  const found = open ? folded.filter((x) => words.every((w) => x.k.includes(w))).map((x) => x.o) : [];
  const shown = found.slice(0, 40);
  const choose = (o: ClientOption) => { onPick(o.id); setQ(""); setOpen(false); };
  const move = (d: number) => {
    const next = Math.min(Math.max(active + d, 0), Math.max(shown.length - 1, 0));
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
  };
  return (
    <div className="w-full" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <div className="relative">
        <Search size={15} className="pointer-events-none absolute left-3 top-3 text-muted" />
        <input className="input !pl-9" role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-activedescendant={open && shown[active] ? `${id}-${active}` : undefined} aria-label={label} autoComplete="off"
          placeholder={l("Chercher un autre client…", "Search another client…")} value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(0); }} onClick={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); if (!open) setOpen(true); else move(1); }
            else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
            else if (e.key === "Enter") { e.preventDefault(); const o = shown[active]; if (open && o) choose(o); }
            else if (e.key === "Escape") setOpen(false);
          }} />
      </div>
      {open && (
        <ul id={`${id}-list`} role="listbox" aria-label={label} className="glass-flat mt-1 max-h-60 overflow-auto p-1 text-sm">
          {shown.map((o, i) => (
            <li key={o.id} id={`${id}-${i}`} role="option" aria-selected={i === active} tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)} onMouseEnter={() => setActive(i)}
              className={`flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 ${i === active ? "bg-white/10" : ""}`}>
              <span>{o.name}</span><span className="text-xs text-muted">{type(o.clientType)}{o.status && o.status !== "active" ? ` · ${o.status}` : ""}</span>
            </li>))}
          {!shown.length && <li className="px-3 py-2 text-muted">{l("Aucun client trouvé.", "No client found.")}</li>}
          {found.length > shown.length && <li className="px-3 py-2 text-xs text-muted">{l(`${found.length - shown.length} autres : précisez la recherche.`, `${found.length - shown.length} more: narrow the search.`)}</li>}
        </ul>
      )}
    </div>
  );
}

export function TargetLabel({ target, options }: { target: ClientTarget | null; options: Map<string, ClientOption> }) {
  const l = useL();
  const type = useClientType();
  if (!target) return <span className="text-warn">{l("Aucun choix", "Nothing chosen")}</span>;
  if (target.kind === "internal") return <span className="font-medium">{l("Temps interne (non facturable)", "Internal time (not billable)")}</span>;
  if (target.kind === "skip") return <span className="font-medium">{l("Ne pas importer", "Do not import")}</span>;
  if (target.kind === "per_row") return <span className="font-medium">{l("Choisi ligne par ligne", "Chosen line by line")}</span>;
  const c = options.get(target.id);
  return <span className="inline-flex flex-wrap items-center gap-1"><span className="font-medium">{c?.name ?? "?"}</span>{c && <Chip>{type(c.clientType)}</Chip>}</span>;
}

export function Choice({ on, onClick, children, disabled }: { on: boolean; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" className={`btn !px-3 !py-1.5 text-left !text-[13px] ${on ? "btn-primary" : ""}`} aria-pressed={on} disabled={disabled} onClick={onClick}>{children}</button>
  );
}
