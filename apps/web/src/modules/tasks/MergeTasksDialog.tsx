import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { api } from "../../lib/api";
import { useDebounced } from "../../lib/useDebounced";
import { useL } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";
import type { TaskRow } from "./TasksPage";

type Row = Pick<TaskRow, "id" | "title" | "number" | "clientId" | "clientName" | "status"> & { createdAt?: string };
const label = (t: Row) => `${t.number != null ? `#${t.number} ` : ""}${t.title}`;
/** The oldest task (lowest number, else earliest creation) is the default one to keep. */
const oldest = (list: Row[]) => [...list].sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))[0];

/** Merge tasks of one client into one. `initial` = the tasks already chosen; with `search` the person can add more tasks of the same client (task window). */
export default function MergeTasksDialog({ initial, keepId, search, onClose, onDone }: { initial: Row[]; keepId?: string; search?: boolean; onClose: () => void; onDone: () => void }) {
  const l = useL();
  const qc = useQueryClient();
  const [picked, setPicked] = useState<Row[]>(initial);
  const [target, setTarget] = useState(keepId ?? oldest(initial)?.id ?? "");
  const [q, setQ] = useState("");
  const dq = useDebounced(q);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const clientId = initial[0]?.clientId ?? null;
  const found = useQuery({
    queryKey: ["tasks-merge-search", clientId, dq], enabled: Boolean(search && clientId),
    queryFn: () => api<Row[]>(`/api/tasks?${new URLSearchParams({ client: clientId!, status: "all", ...(dq ? { q: dq } : {}) })}`),
  });
  const choices = (found.data ?? []).filter((t) => !picked.some((p) => p.id === t.id)).slice(0, 30);
  const remove = (id: string) => { const n = picked.filter((p) => p.id !== id); setPicked(n); if (id === target) setTarget(oldest(n)?.id ?? ""); };
  const sources = picked.filter((p) => p.id !== target);
  const go = async () => {
    setBusy(true); setError("");
    try {
      const r = await api<{ entries: number; notes: number; files: number; subtasks: number; sources: unknown[] }>(`/api/tasks/${target}/merge`, { method: "POST", body: { sourceIds: sources.map((s) => s.id) } });
      for (const k of ["tasks", "task", "tasks-counts", "pipeline", "tasks-open-list", "billing"]) await qc.invalidateQueries({ queryKey: [k] });
      window.alert(l(`${r.sources.length} tâche(s) fusionnée(s). Déplacé : ${r.entries} entrée(s) de temps, ${r.notes} note(s), ${r.files} fichier(s), ${r.subtasks} sous-tâche(s).`,
        `${r.sources.length} task(s) merged. Moved: ${r.entries} time entr${r.entries === 1 ? "y" : "ies"}, ${r.notes} note(s), ${r.files} file(s), ${r.subtasks} sub-task(s).`));
      onDone();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={l("Fusionner des tâches", "Merge tasks")} onClose={onClose}>
      <p className="mb-2 text-sm">{l("Choisissez la tâche à conserver. Les autres y seront fusionnées.", "Choose the task to keep. The others are merged into it.")}</p>
      {clientId && <p className="mb-2 text-xs text-muted">{l("Client :", "Client:")} <b>{initial[0]?.clientName ?? "—"}</b></p>}
      <ul className="mb-3 space-y-1" role="radiogroup" aria-label={l("Tâche à conserver", "Task to keep")}>
        {picked.map((t) => (
          <li key={t.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-black/5">
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2"><input type="radio" name="keep" checked={t.id === target} onChange={() => setTarget(t.id)} />
              <span className="min-w-0 break-words">{label(t)}</span>{t.id === target && <span className="chip shrink-0 text-xs">{l("Conservée", "Kept")}</span>}</label>
            {picked.length > 2 || search ? <button type="button" className="text-muted hover:text-danger" onClick={() => remove(t.id)} aria-label={l("Retirer", "Remove")}><X size={14} /></button> : null}
          </li>))}
      </ul>
      {search && (
        <div className="mb-3">
          <input className="input mb-1" placeholder={l("Chercher une autre tâche de ce client…", "Search another task of this client…")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={l("Rechercher une tâche", "Search a task")} />
          <ul className="max-h-40 overflow-auto">{choices.map((t) => <li key={t.id}><button type="button" className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-black/5" onClick={() => setPicked((p) => [...p, t])}>{label(t)}</button></li>)}
            {!choices.length && !found.isLoading && <li className="px-2 py-1.5 text-sm text-muted">{l("Aucune autre tâche trouvée.", "No other task found.")}</li>}</ul>
        </div>)}
      <div className="glass-flat mb-3 p-3 text-xs text-muted">
        {l("Sera déplacé vers la tâche conservée : le temps saisi, les notes, les fichiers, les sous-tâches, la liste de vérification, les liens d'attente et les lignes à facturer. Le temps déjà facturé reste facturé. Les tâches fusionnées sont fermées et retirées des listes (non supprimées). La tâche conservée garde son titre, son client, ses responsables, son échéance et son statut.",
          "Moved to the kept task: logged time, notes, files, sub-tasks, checklist, waiting links and billing lines. Time already invoiced stays invoiced. Merged tasks are closed and removed from the lists (not deleted). The kept task keeps its title, client, assignees, due date and status.")}
      </div>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>{l("Annuler", "Cancel")}</button>
        <button className="btn btn-primary" disabled={busy || sources.length < 1} onClick={() => void go()}>{l(`Fusionner ${sources.length} tâche(s) dans « ${target ? label(picked.find((p) => p.id === target)!) : ""} »`, `Merge ${sources.length} task(s) into "${target ? label(picked.find((p) => p.id === target)!) : ""}"`)}</button></div>
    </Modal>
  );
}
