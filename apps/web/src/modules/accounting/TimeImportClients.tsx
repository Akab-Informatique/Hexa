import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, RefreshCw, Search } from "lucide-react";
import type { AnalyzeResult, ClientOption, ClientTarget } from "@hexa/shared/timeImport";
import { useL } from "../../lib/l";
import { Chip } from "../../components/kit";
import { isPrefilled, sumHours, targetKey, type Choices, type ClientState } from "./timeImportPlan";
import { Choice, ClientSearch, fold, Paged, RowFacts, TargetLabel, useClientType, useHours } from "./TimeImportParts";

interface Props {
  a: AnalyzeResult; choices: Choices; states: ClientState[];
  setClient: (name: string, t: ClientTarget | null) => void;
  setRow: (row: number, t: ClientTarget | null) => void;
  verified: boolean; onVerified: (v: boolean) => void;
  onRefresh: () => void; refreshing: boolean;
}

export function ClientsStep({ a, choices, states, setClient, setRow, verified, onVerified, onRefresh, refreshing }: Props) {
  const l = useL();
  const [search, setSearch] = useState("");
  const [onlyTodo, setOnlyTodo] = useState(false);
  const [showBilled, setShowBilled] = useState(false);
  const options = useMemo(() => new Map(a.clientOptions.map((o) => [o.id, o])), [a.clientOptions]);
  // Which file names point to the same portal client (only information).
  const shared = new Map<string, string[]>();
  for (const s of states) if (s.target?.kind === "client") shared.set(s.target.id, [...(shared.get(s.target.id) ?? []), s.m.name]);

  const required = states.filter((s) => s.required);
  const todo = required.filter((s) => !s.done);
  const rank = { none: 0, suggested: 1, saved: 2, exact: 3 } as const;
  const term = fold(search.trim());
  // The order never depends on what was just chosen: cards do not jump under the mouse.
  const visible = (list: ClientState[]) => list.filter((s) => (!term || fold(`${s.m.name} ${s.target?.kind === "client" ? options.get(s.target.id)?.name ?? "" : ""}`).includes(term)) && (!onlyTodo || !s.done)).sort((x, y) => rank[x.m.match] - rank[y.m.match] || x.m.name.localeCompare(y.m.name));
  const toChoose = visible(required.filter((s) => !isPrefilled(s.m)));
  const prefilled = required.filter((s) => isPrefilled(s.m));
  const others = visible(states.filter((s) => !s.required));
  const card = (s: ClientState) => <NameCard key={s.m.name} s={s} options={options} all={a.clientOptions} choices={choices} shared={s.target?.kind === "client" ? (shared.get(s.target.id) ?? []).filter((n) => n !== s.m.name) : []} setClient={setClient} setRow={setRow} />;

  return (
    <div className="space-y-4">
      <div className="glass space-y-3 p-4">
        <p className="text-sm">{l("Chaque nom du fichier doit être relié au bon client du portail. Un mauvais choix = un client facturé par erreur.", "Every name in the file must be linked to the right portal client. A wrong choice = a client billed by mistake.")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone={todo.length ? "warn" : "ok"}>{todo.length ? l(`${todo.length} sur ${required.length} à choisir`, `${todo.length} of ${required.length} to choose`) : l(`Les ${required.length} noms ont un choix`, `All ${required.length} names have a choice`)}</Chip>
          <div className="relative min-w-[200px] flex-1"><Search size={15} className="pointer-events-none absolute left-3 top-3 text-muted" /><input className="input !pl-9" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={l("Chercher un nom…", "Search a name…")} aria-label={l("Chercher un nom du fichier", "Search a file name")} /></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={onlyTodo} onChange={(e) => setOnlyTodo(e.target.checked)} />{l("À choisir seulement", "Only those to choose")}</label>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <a className="inline-flex items-center gap-1 font-medium underline" href="/clients" target="_blank" rel="noreferrer">{l("Client absent ? Créez-le dans Clients", "Missing client? Create it in Clients")}<ExternalLink size={13} /></a>
          <button type="button" className="btn" disabled={refreshing} onClick={onRefresh}><RefreshCw size={14} />{l("Rafraîchir la liste", "Refresh the list")}</button>
          <span className="text-xs text-muted">{l("Vos choix sont conservés.", "Your choices are kept.")}</span>
        </div>
      </div>

      {toChoose.length > 0 && <><h2 className="font-semibold">{l("À choisir", "To choose")} ({toChoose.length})</h2><Paged items={toChoose} render={card} /></>}

      {prefilled.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-semibold">{l("Correspondances à vérifier", "Matches to check")} ({prefilled.length})</h2>
          {/* All shown, never paged: the checkbox below vouches for every one of them. */}
          {visible(prefilled).map(card)}
          <label className="glass flex items-start gap-3 p-4 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]" checked={verified} disabled={!verified && visible(prefilled).length < prefilled.length} onChange={(e) => onVerified(e.target.checked)} />
            <span>{prefilled.length === 1 ? l("J'ai vérifié cette correspondance", "I have checked this match") : l(`J'ai vérifié ces ${prefilled.length} correspondances`, `I have checked these ${prefilled.length} matches`)}{visible(prefilled).length < prefilled.length && <span className="block text-xs text-warn">{l("Retirez la recherche et le filtre pour les voir toutes avant de cocher.", "Clear the search and the filter to see them all before ticking.")}</span>}</span></label>
        </section>
      )}

      {others.length > 0 && (
        <section className="space-y-3">
          <button type="button" className="flex items-center gap-2 text-left font-semibold" aria-expanded={showBilled} onClick={() => setShowBilled(!showBilled)}>
            {showBilled ? <ChevronDown size={16} /> : <ChevronRight size={16} />}{l("Noms sans rien à importer (déjà facturés ou ignorés)", "Names with nothing to import (already billed or skipped)")} ({others.length})
          </button>
          {showBilled && <Paged items={others} render={card} />}
        </section>
      )}
    </div>
  );
}

function NameCard({ s, options, all, choices, shared, setClient, setRow }: {
  s: ClientState; options: Map<string, ClientOption>; all: ClientOption[]; choices: Choices; shared: string[];
  setClient: Props["setClient"]; setRow: Props["setRow"];
}) {
  const l = useL();
  const h = useHours();
  const type = useClientType();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const mine = choices.clients[s.m.name];
  const prefilled = isPrefilled(s.m);
  const picking = editing || !prefilled || !s.target;
  const pick = (t: ClientTarget | null) => { setClient(s.m.name, t); setEditing(false); if (t?.kind === "per_row") setOpen(true); };
  const kind = (k: ClientTarget["kind"], label: string) => <Choice on={s.target?.kind === k} onClick={() => pick({ kind: k } as ClientTarget)}>{label}</Choice>;
  const chip = mine && s.target && targetKey(mine) !== s.m.targetId ? <Chip tone="ok">{prefilled ? l("Changé par vous", "Changed by you") : l("Choisi par vous", "Chosen by you")}</Chip>
    : s.target && s.m.match === "exact" ? <Chip tone="ok">{l("Correspondance exacte", "Exact match")}</Chip>
      : s.target && s.m.match === "saved" ? <Chip>{l("Choix déjà enregistré", "Saved choice")}</Chip>
        : s.m.match === "none" ? <Chip tone="danger">{l("Introuvable", "Not found")}</Chip>
          : <Chip tone="warn">{l("À choisir", "To choose")}</Chip>;
  const unbilled = sumHours(s.candidates);
  return (
    <div className="glass space-y-2 p-4" style={s.required && !s.done ? { borderColor: "var(--warn)" } : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 break-words"><span className="text-xs text-muted">{l("Dans le fichier", "In the file")}</span><div className="font-semibold">{s.m.name || l("(vide)", "(empty)")}</div></div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>{s.rows.length} {l("ligne(s)", "line(s)")} · {h(s.m.unbilledHours)} {l("non facturées", "unbilled")}{unbilled !== s.m.unbilledHours ? ` · ${h(unbilled)} ${l("à importer", "to import")}` : ""}</span>{chip}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">→</span><TargetLabel target={s.target} options={options} />
        {prefilled && s.target && <button type="button" className="btn !py-1" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? l("Fermer", "Close") : l("Changer", "Change")}</button>}
        {mine && prefilled && <button type="button" className="btn !py-1" onClick={() => pick(null)}>{l("Revenir à la correspondance", "Back to the match")}</button>}
      </div>
      {shared.length > 0 && <p className="text-xs text-warn">{l(`À noter : « ${shared.join(" », « ")} » pointe aussi vers ce client. C'est permis.`, `Note: “${shared.join("”, “")}” also points to this client. That is allowed.`)}</p>}
      {s.missingRows > 0 && <p className="text-xs text-warn">{l(`${s.missingRows} ligne(s) sans choix : ouvrez les lignes.`, `${s.missingRows} line(s) without a choice: open the lines.`)}</p>}

      {picking && (
        <div className="space-y-2">
          {s.m.suggestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted">{l("Suggestions (à confirmer) :", "Suggestions (to confirm):")}</span>
              {s.m.suggestions.map((g) => { const o = options.get(g.id); return <Choice key={g.id} on={s.target?.kind === "client" && s.target.id === g.id} onClick={() => pick({ kind: "client", id: g.id })}>{g.name}{o ? ` · ${type(o.clientType)}` : ""}</Choice>; })}
            </div>
          )}
          <ClientSearch options={all} label={l(`Client pour « ${s.m.name} »`, `Client for “${s.m.name}”`)} onPick={(id) => pick({ kind: "client", id })} />
          <div className="flex flex-wrap gap-2">
            {kind("internal", l("Temps interne (non facturable)", "Internal time (not billable)"))}
            {kind("skip", l("Ne pas importer", "Do not import"))}
            {kind("per_row", l("Choisir ligne par ligne", "Choose line by line"))}
          </div>
        </div>
      )}

      <button type="button" className="flex items-center gap-1 text-sm text-muted hover:text-white" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{l("Voir les lignes", "See the lines")} ({s.rows.length})
      </button>
      {open && (
        <div className="space-y-2 border-l border-white/10 pl-3">
          <Paged items={s.rows} size={30} render={(r) => {
            const t = choices.rowClients[r.row] ?? null;
            const used = s.candidates.includes(r);
            return (
              <div key={r.row} className="glass-flat space-y-2 p-3">
                <RowFacts r={r} showClient={false} />
                {!used && <p className="text-xs text-muted">{l("Cette ligne ne sera pas importée (déjà facturée, ignorée ou incomplète).", "This line will not be imported (already billed, skipped or incomplete).")}</p>}
                {s.target?.kind === "per_row" && used && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">→</span><TargetLabel target={t} options={options} /></div>
                    <ClientSearch options={all} label={l(`Client pour la ligne ${r.row}`, `Client for row ${r.row}`)} onPick={(id) => setRow(r.row, { kind: "client", id })} />
                    <div className="flex flex-wrap gap-2">
                      <Choice on={t?.kind === "internal"} onClick={() => setRow(r.row, { kind: "internal" })}>{l("Temps interne (non facturable)", "Internal time (not billable)")}</Choice>
                      <Choice on={t?.kind === "skip"} onClick={() => setRow(r.row, { kind: "skip" })}>{l("Ne pas importer", "Do not import")}</Choice>
                    </div>
                  </div>
                )}
              </div>
            );
          }} />
        </div>
      )}
    </div>
  );
}
