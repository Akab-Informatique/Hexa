import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, CircleDot, Merge, Plus, Search, Zap } from "lucide-react";
import { useDebounced } from "../../lib/useDebounced";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, todayISO, useL, useLocale } from "../../lib/l";
import { Chip, Empty, errMsg, Toolbar, useClients, useUsers } from "../../components/kit";
import { Modal, PageHeader } from "../../components/ui";
import TaskDialog from "./TaskDialog";
import AutoTaskRules from "./AutoTaskRules";
import MergeTasksDialog from "./MergeTasksDialog";
import { minLabel, useTaskPatch } from "./timer";

export interface TaskRow {
  id: string; title: string; status: "todo" | "taken" | "doing" | "blocked" | "done"; priority: "low" | "normal" | "high" | "urgent"; assigneeId: string | null; assigneeName: string | null;
  clientId: string | null; clientName: string | null; dueDate: string | null; checklistTotal: number; checklistDone: number; subtaskTotal: number; isWaiting: boolean; visibility: string; recurrence: unknown;
  loggedMinutes?: number; estimateMinutes?: number | null; assignees?: { id: string; name: string }[];
  number?: number | null; taskType?: "standard" | "impot"; hourlyRate?: number | null; createdAt?: string; mergedInto?: { id: string; number: number | null; title: string } | null;
}

/** "Impôt" badge shown next to the title of a tax task. */
export const TaskTypeBadge = ({ type }: { type?: string }) => {
  const l = useL();
  return type === "impot" ? <span className="chip ml-1 align-middle text-[11px]" style={{ background: "rgb(99 102 241 / .18)", borderColor: "transparent" }}>{l("Impôt", "Tax")}</span> : null;
};

/** "Annick", "Annick, Emmy" or "Annick, Emmy +1" (first names, main assignee first). */
export const assigneesLabel = (list: { name: string }[] | undefined, fallback: string | null) => {
  if (!list?.length) return fallback ?? "—";
  const n = list.map((a) => a.name.split(" ")[0]);
  return n.length <= 2 ? n.join(", ") : `${n[0]}, ${n[1]} +${n.length - 2}`;
};

export const priorityTone = (p: string) => (p === "urgent" ? "danger" : p === "high" ? "warn" : "off") as "danger" | "warn" | "off";
export const statusLabel = (l: ReturnType<typeof useL>, s: string) => ({ todo: l("Nouvelle", "New"), taken: l("Prise en charge", "Taken over"), doing: l("En cours", "In progress"), blocked: l("En attente du client", "Waiting for customer"), done: l("Terminée", "Completed") }[s] ?? s);
export const priorityLabel = (l: ReturnType<typeof useL>, p: string) => ({ low: l("Basse", "Low"), normal: l("Normale", "Normal"), high: l("Haute", "High"), urgent: l("Urgente", "Urgent") }[p] ?? p);

/** Compact multi-select for the "assigned to" filter. `value` is the comma-separated query value (me, none, user ids). */
function AssigneeFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const l = useL();
  const users = useUsers();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [open]);
  const sel = value ? value.split(",").filter(Boolean) : [];
  const toggle = (k: string) => onChange((sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k]).join(","));
  const people = users.data ?? [];
  const nameOf = (k: string) => (k === "me" ? l("Moi", "Me") : k === "none" ? l("Non assignée", "Unassigned") : (people.find((u) => u.id === k)?.name.split(" ")[0] ?? "…"));
  const names = sel.map(nameOf);
  const label = !names.length ? l("Tout le monde", "Everyone") : names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
  const shown = people.filter((u) => u.name.toLowerCase().includes(search.trim().toLowerCase()));
  const row = (k: string, text: string) => (
    <label key={k} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-black/5"><input type="checkbox" checked={sel.includes(k)} onChange={() => toggle(k)} />{text}</label>
  );
  return (
    <div className="relative" ref={box}>
      <button type="button" className="input flex !w-auto items-center gap-2" onClick={() => setOpen(!open)} aria-haspopup="listbox" aria-expanded={open} aria-label="assignee">
        <span className="text-muted">{l("Assignée à :", "Assigned to:")}</span><span>{label}</span><ChevronDown size={14} />
      </button>
      {open && (
        <div className="glass solid absolute left-0 top-full z-50 mt-2 w-64 max-w-[85vw] p-2">
          {people.length > 8 && <input className="input mb-2" autoFocus placeholder={l("Rechercher…", "Search…")} value={search} onChange={(e) => setSearch(e.target.value)} />}
          <div className="max-h-64 overflow-auto">
            {row("me", l("Moi", "Me"))}{row("none", l("Non assignée", "Unassigned"))}
            {shown.map((u) => row(u.id, u.name))}
          </div>
          <div className="mt-1 flex justify-end border-t border-black/10 pt-1"><button type="button" className="btn !py-1 text-xs" disabled={!sel.length} onClick={() => onChange("")}>{l("Effacer", "Clear")}</button></div>
        </div>
      )}
    </div>
  );
}

/** The big view of all tasks: filters on top, one row per task, click to open the editor. */
export default function TasksPage() {
  const l = useL();
  const loc = useLocale();
  const { can } = useAuth();
  const qc = useQueryClient();
  const users = useUsers();
  const clients = useClients();
  const [params, setParams] = useSearchParams();
  // Links (the meeting gauges, a person's count) arrive with their filters in the address.
  const [f, setF] = useState({ q: "", assignee: params.get("assignee") ?? "", status: params.get("status") ?? "open", client: params.get("client") ?? "", priority: "", due: params.get("due") ?? "", type: params.get("type") === "impot" ? "impot" : "standard" });
  const [dialog, setDialog] = useState<{ id: string | null } | null>(null);
  const [rules, setRules] = useState(false);
  const [sel, setSel] = useState<string[]>([]); // ticked tasks (for merging)
  const [merge, setMerge] = useState(false);
  const set = (k: keyof typeof f, v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    if (k === "assignee") setParams((p) => { const n = new URLSearchParams(p); if (v) n.set("assignee", v); else n.delete("assignee"); return n; }, { replace: true });
  };

  useEffect(() => { const o = params.get("open"); if (o) { setDialog({ id: o }); setParams({}, { replace: true }); } }, [params, setParams]);

  const dq = useDebounced(f.q); // one request per pause in typing, not per key
  const qs = new URLSearchParams(Object.entries({ ...f, q: dq, parent: "none" }).filter(([, v]) => v)).toString();
  const list = useQuery({ queryKey: ["tasks", qs], queryFn: () => api<TaskRow[]>(`/api/tasks?${qs}`) });
  const counts = useQuery({ queryKey: ["tasks-counts"], queryFn: () => api<Record<"standard" | "impot", { open: number; overdue: number; dueWeek: number }>>("/api/tasks/counts") });
  const today = todayISO();
  const { patchTask, dialog: closeDialog } = useTaskPatch();
  const toggle = async (t: TaskRow) => {
    try { await patchTask(t.id, { status: t.status === "done" ? "todo" : "done" }); await qc.invalidateQueries({ queryKey: ["tasks"] }); await qc.invalidateQueries({ queryKey: ["tasks-counts"] }); }
    catch (e) { alert(errMsg(e)); }
  };

  return (
    <>
      {closeDialog}
      <PageHeader title={l("Tâches", "Tasks")} subtitle={l("Toutes les tâches de l'équipe", "All the team's tasks")}
        actions={<>{can("tasks.automation.manage") && <button className="btn" onClick={() => setRules(true)}><Zap size={16} />{l("Automatisation", "Automation")}</button>}{can("tasks.edit", "tasks.manage", "command.pipeline.edit") && <button className="btn btn-primary" onClick={() => setDialog({ id: null })}><Plus size={16} />{l("Nouvelle tâche", "New task")}</button>}</>} />
      <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label={l("Type de tâches", "Task type")}>
        {([["standard", l("Tâches standards", "Standard tasks")], ["impot", l("Tâches impôts", "Tax tasks")]] as const).map(([k, label]) => {
          const n = counts.data?.[k]; const on = f.type === k;
          return (
            <button key={k} role="tab" aria-selected={on} className="glass-flat flex min-w-[170px] flex-1 cursor-pointer flex-col gap-0.5 p-3 text-left sm:flex-none" onClick={() => set("type", k)}
              style={on ? { background: "linear-gradient(135deg, var(--brand-fill), var(--brand-2-fill))", color: "#fff", borderColor: "transparent" } : undefined}>
              <span className="font-semibold">{label}</span>
              <span className="text-xs" style={{ opacity: on ? 1 : .85 }}>{n ? `${n.open} ${l("ouvertes", "open")} · ${n.overdue} ${l("en retard", "overdue")} · ${n.dueWeek} ${l("cette semaine", "this week")}` : "…"}</span>
            </button>);
        })}
      </div>
      <Toolbar>
        <div className="relative min-w-[200px] flex-1"><Search size={15} className="pointer-events-none absolute left-3 top-3 text-muted" /><input className="input !pl-9" placeholder={l("Rechercher une tâche ou un client…", "Search a task or a client…")} value={f.q} onChange={(e) => set("q", e.target.value)} /></div>
        <select className="input !w-auto" value={f.status} onChange={(e) => set("status", e.target.value)} aria-label="status">
          <option value="open">{l("Ouvertes", "Open")}</option><option value="all">{l("Toutes", "All")}</option><option value="todo">{l("Nouvelles", "New")}</option><option value="taken">{l("Prises en charge", "Taken over")}</option><option value="doing">{l("En cours", "In progress")}</option><option value="blocked">{l("En attente du client", "Waiting for customer")}</option><option value="done">{l("Terminées", "Done")}</option></select>
        <AssigneeFilter value={f.assignee} onChange={(v) => set("assignee", v)} />
        <select className="input !w-auto" value={f.client} onChange={(e) => set("client", e.target.value)} aria-label="client"><option value="">{l("Tous les clients", "All clients")}</option><option value="none">{l("Sans client", "No client")}</option>{clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select className="input !w-auto" value={f.priority} onChange={(e) => set("priority", e.target.value)} aria-label="priority"><option value="">{l("Priorité", "Priority")}</option><option value="urgent">{l("Urgente", "Urgent")}</option><option value="high">{l("Haute", "High")}</option><option value="normal">{l("Normale", "Normal")}</option><option value="low">{l("Basse", "Low")}</option></select>
        <select className="input !w-auto" value={f.due} onChange={(e) => set("due", e.target.value)} aria-label="due"><option value="">{l("Échéance", "Due")}</option><option value="overdue">{l("En retard", "Overdue")}</option><option value="today">{l("Aujourd'hui", "Today")}</option><option value="week">{l("Cette semaine", "This week")}</option><option value="month">{l("Mensuel", "This month")}</option>{f.due === "friday" && <option value="friday">{l("D'ici vendredi", "By Friday")}</option>}</select>
      </Toolbar>

      {sel.length > 0 && (
        <div className="glass-flat mb-3 flex flex-wrap items-center gap-2 p-2.5 text-sm" role="region" aria-label={l("Sélection", "Selection")}>
          <span>{l(`${sel.length} tâche(s) sélectionnée(s)`, `${sel.length} task(s) selected`)}</span>
          {can("tasks.edit", "tasks.manage", "command.pipeline.edit") && <button className="btn btn-primary !py-1" disabled={sel.length < 2} title={sel.length < 2 ? l("Cochez au moins 2 tâches", "Tick at least 2 tasks") : undefined} onClick={() => setMerge(true)}><Merge size={15} />{l("Fusionner", "Merge")}</button>}
          <button className="btn !py-1" onClick={() => setSel([])}>{l("Désélectionner", "Clear")}</button>
        </div>)}
      <div className="glass overflow-x-auto p-2">
        {list.isError ? <p role="alert" className="p-4 text-sm text-danger">{l("Impossible de charger les tâches.", "Could not load the tasks.")}</p> : list.isLoading ? <p className="p-4 text-sm text-muted">…</p> : list.data?.length === 0 ? <Empty>{f.type === "impot" ? l("Aucune tâche impôt.", "No tax tasks.") : l("Aucune tâche standard.", "No standard tasks.")}</Empty> : (
          <table className="grid">
            <thead><tr><th style={{ width: 32 }} aria-label={l("Sélection", "Selection")} /><th style={{ width: 40 }} /><th>{l("Tâche", "Task")}</th><th>{l("Client", "Client")}</th><th>{l("Assignée à", "Assignee")}</th><th>{l("Échéance", "Due")}</th><th className="text-right">{l("Temps", "Time")}</th><th>{l("Priorité", "Priority")}</th><th>{l("Statut", "Status")}</th></tr></thead>
            <tbody>{list.data?.map((t) => (
              <tr key={t.id} className="cursor-pointer" onClick={() => setDialog({ id: t.id })}>
                <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.includes(t.id)} onChange={() => setSel((s) => (s.includes(t.id) ? s.filter((x) => x !== t.id) : [...s, t.id]))} aria-label={l("Sélectionner la tâche", "Select task")} /></td>
                <td onClick={(e) => { e.stopPropagation(); void toggle(t); }}><span className="grid h-5 w-5 place-items-center rounded-md border border-white/30" style={t.status === "done" ? { background: "var(--ok)", borderColor: "transparent" } : undefined}>{t.status === "done" && <Check size={13} color="#000" />}</span></td>
                <td><div className={`font-medium ${t.status === "done" ? "text-muted line-through" : ""}`}>{t.number != null && <span className="mr-1.5 text-xs font-normal text-muted">#{t.number}</span>}{t.title}<TaskTypeBadge type={t.taskType} />{t.isWaiting && " ⏳"}{t.recurrence ? " ↻" : ""}{t.visibility === "private" ? " 🔒" : ""}</div>
                  {(t.checklistTotal > 0 || t.subtaskTotal > 0) && <div className="text-xs text-muted">{t.checklistTotal > 0 && `☑ ${t.checklistDone}/${t.checklistTotal}`} {t.subtaskTotal > 0 && `· ${t.subtaskTotal} ${l("sous-tâches", "sub-tasks")}`}</div>}</td>
                <td className="text-muted">{t.clientName ?? <span className="chip text-warn" title={l("Assignez un client à cette tâche", "Assign a client to this task")}>{l("Sans client", "No client")}</span>}</td><td className="text-muted" title={t.assignees?.map((a) => a.name).join(", ")}>{assigneesLabel(t.assignees, t.assigneeName)}</td>
                <td className="whitespace-nowrap" style={{ color: t.dueDate && t.dueDate < today && t.status !== "done" ? "var(--danger)" : undefined }}>{fmtDate(t.dueDate, loc)}</td>
                <td className="whitespace-nowrap text-right" style={{ fontVariantNumeric: "tabular-nums", color: t.estimateMinutes && (t.loggedMinutes ?? 0) > t.estimateMinutes ? "var(--warn)" : undefined }}
                  title={t.estimateMinutes ? l("Temps saisi / estimé", "Logged / estimate") : l("Temps saisi", "Logged")}>
                  {(t.loggedMinutes ?? 0) > 0 ? minLabel(t.loggedMinutes!) : "—"}{t.estimateMinutes ? ` / ${minLabel(t.estimateMinutes)}` : ""}</td>
                <td><Chip tone={priorityTone(t.priority)}>{priorityLabel(l, t.priority)}</Chip></td>
                <td><Chip tone={t.status === "done" ? "ok" : t.status === "blocked" ? "danger" : t.status === "doing" ? "warn" : "off"}><CircleDot size={11} />{statusLabel(l, t.status)}</Chip></td>
              </tr>))}</tbody>
          </table>
        )}
      </div>
      {merge && (() => {
        const chosen = (list.data ?? []).filter((t) => sel.includes(t.id));
        const same = chosen.length > 0 && chosen.every((t) => t.clientId && t.clientId === chosen[0]?.clientId);
        return same ? <MergeTasksDialog initial={chosen} onClose={() => setMerge(false)} onDone={() => { setMerge(false); setSel([]); }} /> : (
          <Modal title={l("Fusionner des tâches", "Merge tasks")} onClose={() => setMerge(false)}><p className="mb-4 text-sm text-danger" role="alert">{l("Les tâches à fusionner doivent appartenir au même client.", "Tasks to merge must belong to the same client.")}</p><div className="flex justify-end"><button className="btn" onClick={() => setMerge(false)}>{l("Fermer", "Close")}</button></div></Modal>);
      })()}
      {rules && <AutoTaskRules onClose={() => setRules(false)} />}
      {dialog && <TaskDialog taskId={dialog.id} defaults={dialog.id ? undefined : { taskType: f.type }} onClose={() => setDialog(null)} />}
    </>
  );
}
