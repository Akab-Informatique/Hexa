import { useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import type { AnalyzeResult, UserOption } from "@hexa/shared/timeImport";
import { useL } from "../../lib/l";
import { Chip } from "../../components/kit";
import { isPrefilled, serviceOf, type Choices, type EmployeeState } from "./timeImportPlan";
import { useHours } from "./TimeImportParts";

interface Props {
  a: AnalyzeResult; choices: Choices; states: EmployeeState[];
  setEmployee: (name: string, id: string | null) => void;
  setService: (service: string, v: { title: string; taskType: "standard" | "impot" }) => void;
  verified: boolean; onVerified: (v: boolean) => void;
  onRefresh: () => void; refreshing: boolean;
}

export function PeopleStep({ a, choices, states, setEmployee, setService, verified, onVerified, onRefresh, refreshing }: Props) {
  const l = useL();
  const [showOthers, setShowOthers] = useState(false);
  const required = states.filter((s) => s.required);
  const toChoose = required.filter((s) => !isPrefilled(s.m));
  const prefilled = required.filter((s) => isPrefilled(s.m));
  const others = states.filter((s) => !s.required);
  const todo = required.filter((s) => !s.target).length;
  const card = (s: EmployeeState) => <Person key={s.m.name} s={s} users={a.userOptions} mine={choices.employees[s.m.name]} setEmployee={setEmployee} />;
  return (
    <div className="space-y-4">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">{l("Employés", "Employees")}</h2>
          <Chip tone={todo ? "warn" : "ok"}>{todo ? l(`${todo} sur ${required.length} à choisir`, `${todo} of ${required.length} to choose`) : l("Tous choisis", "All chosen")}</Chip>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">{l("La personne n'a pas de compte ? Créez-le d'abord.", "The person has no account? Create it first.")}</span>
          <a className="inline-flex items-center gap-1 font-medium underline" href="/admin/users" target="_blank" rel="noreferrer">{l("Administration › Utilisateurs", "Administration › Users")}<ExternalLink size={13} /></a>
          <button type="button" className="btn" disabled={refreshing} onClick={onRefresh}><RefreshCw size={14} />{l("Rafraîchir la liste", "Refresh the list")}</button>
        </div>
        {toChoose.map(card)}
        {prefilled.length > 0 && (
          <>
            {prefilled.map(card)}
            <label className="glass flex items-start gap-3 p-4 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]" checked={verified} onChange={(e) => onVerified(e.target.checked)} />
              <span>{prefilled.length === 1 ? l("J'ai vérifié cette correspondance d'employé", "I have checked this employee match") : l(`J'ai vérifié ces ${prefilled.length} correspondances d'employés`, `I have checked these ${prefilled.length} employee matches`)}</span></label>
          </>
        )}
        {others.length > 0 && <>
          <button type="button" className="text-sm text-muted hover:text-white" aria-expanded={showOthers} onClick={() => setShowOthers(!showOthers)}>{l("Employés sans rien à importer", "Employees with nothing to import")} ({others.length})</button>
          {showOthers && others.map(card)}
        </>}
      </section>

      <section className="glass space-y-3 p-4">
        <h2 className="font-semibold">{l("Services", "Services")}</h2>
        <p className="text-sm text-muted">{l("Le titre paraît sur la facture. Type « Impôt » : dans QuickBooks, un particulier va à l'article T1, une compagnie à l'article T2.", "The title shows on the invoice. Type “Tax”: in QuickBooks, an individual goes to item T1, a company to item T2.")}</p>
        {a.services.map((s) => {
          const v = serviceOf(choices, s);
          const name = s.service || l("(sans service)", "(no service)");
          return (
            <div key={s.service} className="glass-flat grid grid-cols-1 gap-2 p-3 sm:grid-cols-[1fr_2fr_10rem] sm:items-end">
              <div className="min-w-0 break-words text-sm"><span className="label">{l("Dans le fichier", "In the file")}</span><b>{name}</b> <span className="text-xs text-muted">· {s.rows} {l("ligne(s)", "line(s)")}</span></div>
              <label><span className="label">{l("Titre sur la facture", "Title on the invoice")}</span><input className="input" maxLength={200} value={v.title} aria-invalid={!v.title.trim() || undefined} onChange={(e) => setService(s.service, { title: e.target.value, taskType: v.taskType })} /></label>
              <label><span className="label">{l("Type", "Type")}</span><select className="input" value={v.taskType} onChange={(e) => setService(s.service, { title: v.title, taskType: e.target.value as "standard" | "impot" })}><option value="standard">{l("Standard", "Standard")}</option><option value="impot">{l("Impôt", "Tax")}</option></select></label>
            </div>
          );
        })}
      </section>
    </div>
  );
}

function Person({ s, users, mine, setEmployee }: { s: EmployeeState; users: UserOption[]; mine?: string; setEmployee: Props["setEmployee"] }) {
  const l = useL();
  const h = useHours();
  const chip = mine && mine !== s.m.targetId && s.target ? <Chip tone="ok">{l("Choisi par vous", "Chosen by you")}</Chip>
    : s.target && s.m.match === "exact" ? <Chip tone="ok">{l("Correspondance exacte", "Exact match")}</Chip>
      : s.target && s.m.match === "saved" ? <Chip>{l("Choix déjà enregistré", "Saved choice")}</Chip>
        : s.target ? <Chip tone="ok">{l("Choisi par vous", "Chosen by you")}</Chip>
          : s.m.match === "none" ? <Chip tone="danger">{l("Introuvable", "Not found")}</Chip> : <Chip tone="warn">{l("À choisir", "To choose")}</Chip>;
  const inactive = users.find((u) => u.id === s.target)?.active === false;
  return (
    <div className="glass space-y-2 p-4" style={s.required && !s.target ? { borderColor: "var(--warn)" } : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 break-words font-semibold">{s.m.name || l("(vide)", "(empty)")}</div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted"><span>{s.m.rows} {l("ligne(s)", "line(s)")} · {h(s.m.unbilledHours)} {l("non facturées", "unbilled")}</span>{chip}</div>
      </div>
      {!s.target && s.m.suggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted">{l("Suggestions (à confirmer) :", "Suggestions (to confirm):")}</span>
          {s.m.suggestions.map((g) => <button type="button" key={g.id} className="btn !py-1.5" onClick={() => setEmployee(s.m.name, g.id)}>{g.name}</button>)}
        </div>
      )}
      <select className="input" aria-label={l(`Compte du portail pour ${s.m.name}`, `Portal account for ${s.m.name}`)} value={s.target ?? ""} onChange={(e) => setEmployee(s.m.name, e.target.value || null)}>
        <option value="">{l("— Choisir la personne —", "— Choose the person —")}</option>
        {users.map((u) => <option key={u.id} value={u.id}>{u.name}{u.active ? "" : ` (${l("inactif", "inactive")})`}</option>)}
      </select>
      {inactive && <p className="text-xs text-warn">{l("Ce compte est inactif.", "This account is inactive.")}</p>}
    </div>
  );
}
