import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, Clock, Download, GripVertical, Merge, Eye, FileText, Mail, Pause, Pencil, Play, Plus, Square, Trash2 } from "lucide-react";
import { MIN_TIMER_SECONDS } from "@hexa/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, useL, useLocale } from "../../lib/l";
import { Chip, errMsg, FormFields, useClients, useFieldErrors, useUsers, validateRequired, type FieldDef } from "../../components/kit";
import { Modal } from "../../components/ui";
import FilePreview from "../../components/FilePreview";
import MergeTasksDialog from "./MergeTasksDialog";
import { MentionInput, NoteBody, TagPicker, type Colleague } from "./mentions";
import { TaskTypeBadge, type TaskRow } from "./TasksPage";
import { AddTimeDialog, autoStartPref, clock, EditTimeDialog, LogTimeDialog, minLabel, setAutoStartPref, useElapsed, useTimerActions, useTimerState, useTaskPatch, SHORT_NOTICE, type Stopped, type TaskTimeEntry } from "./timer";

interface Full extends TaskRow {
  description: string; startDate: string | null; estimateMinutes: number | null; visibility: string; waitsForId: string | null; waitsForTitle: string | null;
  recurrence: { every: number; unit: string; until?: string | null } | null; tags: string[]; createdBy: string | null; isWaiting: boolean;
  checklist: { id: string; text: string; done: boolean; assigneeUserId?: string | null; assigneeName?: string | null }[]; notes: { id: string; body: string; userName: string | null; createdAt: string; audience: "internal" | "client"; mentions?: Colleague[] }[];
  timeEntries: TaskTimeEntry[];
  subtasks: { id: string; title: string; status: string }[]; viewers: { id: string; name: string }[];
  kind: "normal" | "continuous" | "daily"; startTime: string | null; dueTime: string | null; remindEveryDays: number | null; lastCheckedOn: string | null;
}
interface TaskFile { id: string; name: string; size: number; byName: string | null; createdAt?: string }

/** New task: the people given in `defaults` (assigneeIds or assigneeId), else the creator. */
const defaultAssignees = (d: Record<string, unknown> | undefined, me?: string): string[] =>
  Array.isArray(d?.assigneeIds) ? (d.assigneeIds as string[]) : typeof d?.assigneeId === "string" && d.assigneeId ? [d.assigneeId] : d && "assigneeId" in d ? [] : me ? [me] : [];

/** Create or edit a task: details, recurrence, checklist, notes and sub-tasks in one place. */
export interface MailSource { messageId: string; mailbox?: string; attachments: { id: string; name: string; size: number }[] }
export default function TaskDialog({ taskId, defaults, mail, onClose }: { taskId: string | null; defaults?: Record<string, unknown>; mail?: MailSource; onClose: () => void }) {
  const l = useL();
  const loc = useLocale();
  const { me, can } = useAuth();
  const qc = useQueryClient();
  const users = useUsers();
  const detail = useQuery({ queryKey: ["task", taskId], queryFn: () => api<Full>(`/api/tasks/${taskId}`), enabled: Boolean(taskId) });
  const open = useQuery({ queryKey: ["tasks-open-list"], queryFn: () => api<TaskRow[]>("/api/tasks?status=open&parent=none") });
  const [values, setValues] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const fe = useFieldErrors();
  const [busy, setBusy] = useState(false);
  const [newItem, setNewItem] = useState("");
  const [draftItems, setDraftItems] = useState<string[]>([]); // bullet points of a task not saved yet
  const [newNote, setNewNote] = useState("");
  const [noteMentions, setNoteMentions] = useState<Colleague[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [audience, setAudience] = useState<"internal" | "client">("internal");
  const [viewerIds, setViewerIds] = useState<string[] | null>(null);
  const [assigneeIds, setAssigneeIds] = useState<string[] | null>(null);

  // The timer: starts by itself when a task is opened (unless switched off), keeps running when this window is closed.
  const timer = useTimerState();
  const acts = useTimerActions();
  const [auto, setAuto] = useState(autoStartPref);
  const [log, setLog] = useState<Stopped | null>(null);
  const [editEntry, setEditEntry] = useState<TaskTimeEntry | null>(null);
  const [changeClient, setChangeClient] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [pickEntry, setPickEntry] = useState<TaskTimeEntry | null>(null); // administrator: one entry picked, to edit or delete
  const isTimeAdmin = can("mytools.timesheet.adminedit");
  const [addTime, setAddTime] = useState(false);
  const { patchTask, dialog: closeDialog } = useTaskPatch();
  const [closing, setClosing] = useState(false);
  const [short, setShort] = useState(false); // last stop was under 5 min: nothing recorded
  const closeOk = useRef(false);
  const clientOk = useRef(false);
  const [impact, setImpact] = useState<null | { total: number; movable: number; billed: number }>(null); // the client was changed and the task has time: confirm first
  const tried = useRef(false);
  const segs = useQuery({ queryKey: ["task-segments", taskId], queryFn: () => api<{ id: string; minutes: number; startedAt: string }[]>(`/api/tasks/${taskId}/segments`), enabled: Boolean(taskId) && timer.enabled });
  const runHere = Boolean(taskId) && timer.state?.running?.taskId === taskId;
  const runElsewhere = Boolean(timer.state?.running) && !runHere;
  const elapsed = useElapsed(runHere ? timer.state?.running?.startedAt : undefined, timer.skew, runHere ? timer.state?.running?.pausedAt : undefined);
  const pausedHere = runHere && Boolean(timer.state?.running?.pausedAt);
  const pendingHere = segs.data ?? [];
  useEffect(() => {
    if (tried.current || !taskId || !detail.data || !timer.loaded || !timer.enabled || !auto) return;
    tried.current = true;
    const x = detail.data;
    const mine = can("tasks.manage", "command.pipeline.manage") || x.createdBy === me.user?.id || Boolean(x.assignees?.some((a) => a.id === me.user?.id)) || x.assigneeId === me.user?.id;
    if (!mine || x.status === "done" || timer.state?.running) return;
    void acts.start(taskId).catch(() => undefined);
  }, [detail.data, timer.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const newClientId = !taskId && typeof (values ?? defaults)?.clientId === "string" ? String((values ?? defaults)?.clientId) : "";
  const resourceQ = useQuery({ queryKey: ["client-resource", newClientId], queryFn: () => api<{ resource?: { id: string | null; name: string | null } }>(`/api/clients/${newClientId}`), enabled: Boolean(newClientId), retry: false });
  const t = detail.data;
  const form = values ?? (t
    ? { ...t, assigneeId: t.assigneeId ?? "", clientId: t.clientId ?? "", dueDate: t.dueDate ?? "", startDate: t.startDate ?? "", startTime: t.startTime ?? "", dueTime: t.dueTime ?? "", remindEveryDays: t.remindEveryDays ?? "", estimateMinutes: t.estimateMinutes ?? "", waitsForId: t.waitsForId ?? "", tags: t.tags.join(", "), taskType: t.taskType ?? "standard", hourlyRate: t.hourlyRate ?? "", recEvery: t.recurrence?.every ?? "", recUnit: t.recurrence?.unit ?? "week", recUntil: t.recurrence?.until ?? "" }
    : { status: "todo", priority: "normal", kind: "normal", visibility: "team", assigneeId: me.user?.id, recUnit: "week", ...defaults });
  const editable = !t || !t.mergedInto && (can("tasks.manage", "command.pipeline.manage") || t.createdBy === me.user?.id || Boolean(t.assignees?.some((a) => a.id === me.user?.id)) || t.assigneeId === me.user?.id);
  const canRate = can("clients.billing.manage", "accounting.approvals.manage", "accounting.invoices.manage");
  const links = useQuery({ queryKey: ["task-client-links", form.clientId], queryFn: () => api<{ id: string; clientId: string; name: string; kind: string; label: string }[]>(`/api/tasks/client-links/${form.clientId}`), enabled: Boolean(form.clientId) && (editable || form.taskType === "impot") });
  if (taskId && !t) return null; // after every hook (rules of hooks)
  const kindLabel = (k: string, label: string) => (k === "spouse" ? l("Conjoint(e)", "Spouse") : k === "married" ? l("Marié(e)", "Married") : k === "parent" ? l("Parent", "Parent") : k === "child" ? l("Enfant", "Child") : label || l("Autre", "Other"));
  const selViewers = viewerIds ?? t?.viewers.map((v) => v.id) ?? [];
  // New task with a client: the client's resource person is the default assignee, until the user picks people.
  const defaultsGive = Boolean(defaults && ("assigneeIds" in defaults || "assigneeId" in defaults));
  const resourceId = !defaultsGive && assigneeIds === null && newClientId ? resourceQ.data?.resource?.id ?? null : null;
  const selAssignees = assigneeIds ?? (t ? (t.assignees ?? []).map((a) => a.id) : resourceId ? [resourceId] : defaultAssignees(defaults, me.user?.id));
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["task", taskId] }); await qc.invalidateQueries({ queryKey: ["tasks"] }); await qc.invalidateQueries({ queryKey: ["tasks-counts"] }); await qc.invalidateQueries({ queryKey: ["pipeline"] }); await qc.invalidateQueries({ queryKey: ["tasks-open-list"] }); await qc.invalidateQueries({ queryKey: ["task-timer"] }); await qc.invalidateQueries({ queryKey: ["task-segments"] }); };

  const fields: FieldDef[] = [
    { name: "title", label: ["Titre", "Title"], required: true, span: 2 },
    { name: "description", label: ["Description", "Description"], type: "textarea", rows: 7 },
    { name: "status", label: ["Statut", "Status"], type: "select", required: true, options: [{ value: "todo", label: ["Nouvelle", "New"] }, { value: "taken", label: ["Prise en charge", "Taken over"] }, { value: "doing", label: ["En cours", "In progress"] }, { value: "blocked", label: ["En attente du client", "Waiting for customer"] }, { value: "done", label: ["Terminée", "Completed"] }] },
    { name: "priority", label: ["Priorité", "Priority"], type: "select", required: true, options: [{ value: "low", label: ["Basse", "Low"] }, { value: "normal", label: ["Normale", "Normal"] }, { value: "high", label: ["Haute", "High"] }, { value: "urgent", label: ["Urgente", "Urgent"] }] },
    { name: "clientId", label: ["Client", "Client"], type: "client", required: true },
    { name: "taskType", label: ["Type (Standard / Impôt)", "Type (Standard / Tax)"], type: "select", required: true, options: [{ value: "standard", label: ["Standard", "Standard"] }, { value: "impot", label: ["Impôt", "Tax"] }] },
    ...(canRate ? [{ name: "hourlyRate", label: ["Taux horaire de la tâche", "Task hourly rate"] as [string, string], type: "number" as const, hint: ["Facultatif : remplace le taux du client pour le temps de cette tâche", "Optional: replaces the client rate for this task's time"] as [string, string] }] : []),
    { name: "kind", label: ["Type de tâche", "Kind of task"], type: "select", required: true, options: [{ value: "normal", label: ["Normale", "Normal"] }, { value: "continuous", label: ["Continue (rappel tous les n jours)", "Continuous (reminder every n days)"] }, { value: "daily", label: ["Quotidienne (recommence chaque jour)", "Daily (starts over each day)"] }] },
    ...(form.kind === "continuous" ? [{ name: "remindEveryDays", label: ["Rappel tous les (jours)", "Remind every (days)"] as [string, string], type: "number" as const }] : []),
    { name: "startDate", label: ["Début", "Start"], type: "date" }, { name: "startTime", label: ["Pas avant (heure)", "Not before (time)"], placeholder: "09:00", hint: ["Planifiée à partir de cette heure le jour du début", "Planned from that time on the start day"] },
    { name: "dueDate", label: ["Échéance", "Due"], type: "date" }, { name: "dueTime", label: ["Heure d'échéance", "Due time"], placeholder: "16:30" },
    { name: "estimateMinutes", label: ["Estimation (minutes)", "Estimate (minutes)"], type: "number" },
    { name: "visibility", label: ["Visibilité", "Visibility"], type: "select", required: true, options: [{ value: "team", label: ["Équipe", "Team"] }, { value: "private", label: ["Privée", "Private"] }, { value: "selected", label: ["Personnes choisies", "Selected people"] }] },
    { name: "waitsForId", label: ["Attend la tâche", "Waits for"], type: "select", options: (open.data ?? []).filter((x) => x.id !== taskId).map((x) => ({ value: x.id, label: x.title })), span: 2, hint: ["Ne peut pas être terminée avant l'autre", "Cannot be completed before that one"] },
    { name: "tags", label: ["Étiquettes (séparées par des virgules)", "Tags (comma separated)"], span: 2 },
  ];
  const recFields: FieldDef[] = [
    { name: "recEvery", label: ["Répéter tous les", "Repeat every"], type: "number" },
    { name: "recUnit", label: ["Unité", "Unit"], type: "select", required: true, options: [{ value: "day", label: ["jour(s)", "day(s)"] }, { value: "week", label: ["semaine(s)", "week(s)"] }, { value: "month", label: ["mois", "month(s)"] }, { value: "year", label: ["an(s)", "year(s)"] }] },
    { name: "recUntil", label: ["Jusqu'au", "Until"], type: "date" },
  ];

  // Pasting several lines adds one point per line.
  const addItems = async () => {
    const lines = newItem.split(/\r?\n/).map((x) => x.replace(/^[\s•*-]+/, "").trim()).filter(Boolean);
    if (!lines.length) return;
    if (taskId) await act(async () => { for (const text of lines) await api(`/api/tasks/${taskId}/checklist`, { body: { text } }); setNewItem(""); });
    else { setDraftItems([...draftItems, ...lines]); setNewItem(""); }
  };
  const save = async () => {
    const v = form as Record<string, unknown>;
    // Completing a task with time not yet entered: ask what to do with it.
    if (taskId && t && v.status === "done" && t.status !== "done" && timer.enabled && pendingHere.length > 0 && !closeOk.current) { setClosing(true); return; }
    // Changing the client moves the task's time with it: say how much, and what is already invoiced and stays.
    if (taskId && t && v.clientId && v.clientId !== t.clientId && !clientOk.current) {
      try { const im = await api<{ total: number; movable: number; billed: number }>(`/api/tasks/${taskId}/client-change-impact?to=${String(v.clientId)}`); if (im.total > 0) { setImpact(im); return; } }
      catch (e) { setError(errMsg(e)); return; }
    }
    clientOk.current = false;
    const missing = validateRequired(fields.filter((f) => f.name === "title" || f.name === "clientId"), v, (f) => l(...f.label)); // French message + highlighted field, before anything is sent
    if (Object.keys(missing).length) { fe.set(missing); setError(Object.values(missing)[0]!); return; }
    fe.clear();
    setBusy(true); setError("");
    const body = {
      title: v.title, description: v.description ?? "", status: v.status, priority: v.priority, visibility: v.visibility,
      kind: v.kind ?? "normal", startTime: v.startTime || null, dueTime: v.dueTime || null, remindEveryDays: v.kind === "continuous" && v.remindEveryDays ? Number(v.remindEveryDays) : null,
      assigneeIds: selAssignees, clientId: v.clientId || null, startDate: v.startDate || null, dueDate: v.dueDate || null,
      estimateMinutes: v.estimateMinutes === "" || v.estimateMinutes == null ? null : Number(v.estimateMinutes), waitsForId: v.waitsForId || null,
      tags: String(v.tags ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      taskType: v.taskType === "impot" ? "impot" : "standard",
      ...(canRate ? { hourlyRate: v.hourlyRate === "" || v.hourlyRate == null ? null : Number(v.hourlyRate) } : {}),
      recurrence: v.recEvery ? { every: Number(v.recEvery), unit: v.recUnit, until: v.recUntil || null } : null,
      viewerIds: v.visibility === "selected" ? selViewers : [],
      ...(taskId ? {} : { checklist: [...draftItems, ...(newItem.trim() ? [newItem.trim()] : [])] }),
    };
    try {
      if (taskId) {
        const res = await patchTask(taskId, body); // asks first when my timer runs here and the task is being closed
        if (!res) return; // cancelled: the task stays open, the timer keeps running
        if (res.warning?.code === "billed_time_not_moved") window.alert(l(`${(res.warning.count ?? 0)} entrée(s) de temps déjà facturée(s) sont restées sur l'ancien client.`, `${(res.warning.count ?? 0)} time entr${(res.warning.count ?? 0) > 1 ? "ies" : "y"} already invoiced stayed with the previous client.`));
      } else {
        const made = await api<{ id: string }>("/api/tasks", { body });
        if (mail) {
          try { await api(`/api/tasks/${made.id}/from-mail`, { body: { messageId: mail.messageId, ...(mail.mailbox ? { mailbox: mail.mailbox } : {}) } }); }
          catch (e) { await refresh(); setError(l("Tâche créée, mais le courriel n'a pas pu être joint : ", "Task created, but the e-mail could not be attached: ") + errMsg(e)); setBusy(false); return; }
        }
      }
      await refresh(); onClose();
    } catch (e) { const m = errMsg(e); setError(m); fe.from(e); } finally { setBusy(false); }
  };

  const moveItem = (from: number, to: number) => {
    if (!t || !taskId || to < 0 || to >= t.checklist.length || from === to) return;
    const ids = t.checklist.map((c) => c.id); const [x] = ids.splice(from, 1); ids.splice(to, 0, x!);
    void act(() => api(`/api/tasks/${taskId}/checklist/order`, { method: "PUT", body: { ids } }));
  };
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await refresh(); } catch (e) { setError(errMsg(e)); } };

  return (
    <Modal title={taskId ? `${l("Tâche", "Task")}${t?.number != null ? ` #${t.number}` : ""}` : l("Nouvelle tâche", "New task")} onClose={onClose} xl>
      {!taskId && mail && (
        <div className="glass-flat mb-5 flex items-start gap-3 p-3.5 text-sm"><Mail size={17} className="mt-0.5 shrink-0 text-muted" />
          <span>{l("Le courriel sera joint à la tâche", "The e-mail will be attached to the task")}{mail.attachments.length ? l(` avec ses ${mail.attachments.length} pièce(s) jointe(s)`, ` with its ${mail.attachments.length} attachment(s)`) : ""}.
            <span className="mt-0.5 block text-xs text-muted">{l("La description ci-dessous n'est qu'un résumé : le courriel complet est dans les fichiers de la tâche.", "The description below is only a summary: the whole e-mail is in the task's files.")}</span></span></div>)}
      {t?.taskType === "impot" && <p className="mb-2"><TaskTypeBadge type="impot" /></p>}
      {taskId && t && editable && <p className="mb-3 flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">{l("Client :", "Client:")}</span><b>{t.clientName ?? l("aucun", "none")}</b>
        <button type="button" className="btn !py-1 text-xs" onClick={() => setChangeClient(true)}>{l("Changer de client", "Change client")}</button>
        {t.clientId && !t.mergedInto && can("tasks.edit", "tasks.manage", "command.pipeline.edit") && <button type="button" className="btn !py-1 text-xs" onClick={() => setMergeOpen(true)}><Merge size={13} />{l("Fusionner avec…", "Merge with…")}</button>}</p>}
      {t?.mergedInto && <p role="status" className="mb-3 rounded-lg border border-warn/40 p-3 text-sm text-warn">{l("Fusionnée dans", "Merged into")} <Link className="font-semibold underline" to={`/tasks?open=${t.mergedInto.id}`} onClick={onClose}>{t.mergedInto.number != null ? `#${t.mergedInto.number} ` : ""}{t.mergedInto.title}</Link></p>}
      {t?.isWaiting && <p className="mb-3 text-sm text-warn">⏳ {l("En attente de", "Waiting for")}: {t.waitsForTitle}</p>}
      {taskId && timer.enabled && t && (
        <div className="glass-flat mb-4 flex flex-wrap items-center gap-3 p-3 text-sm">
          <Clock size={16} className="text-muted" />
          {runHere ? (
            <>
              <span className="font-mono text-lg tabular-nums">{clock(elapsed)}</span>
              <span className="text-xs text-muted">{pausedHere ? l("En pause", "Paused") : l("Le chrono continue si vous réduisez ou fermez la fenêtre.", "The timer keeps running if you minimize or close this window.")}</span>
              <span className="flex-1" />
              <button className="btn" onClick={onClose}>{l("Réduire", "Minimize")}</button>
              <button className="btn" onClick={() => void act(async () => { await (pausedHere ? acts.resume() : acts.pause()); })}>{pausedHere ? <Play size={13} /> : <Pause size={13} />}{pausedHere ? l("Reprendre", "Resume") : l("Pause", "Pause")}</button>
              <button className="btn btn-danger" onClick={() => void act(async () => { const r = await acts.stop(); setLog(r); setShort(r === null); })}><Square size={13} fill="currentColor" />{l("Arrêter", "Stop")}</button>
            </>
          ) : runElsewhere ? (
            <>
              <span className="text-muted">{l("Chrono en cours sur", "Timer running on")} <b>{timer.state!.running!.title}</b></span><span className="flex-1" />
              {editable && <button className="btn" onClick={() => void act(async () => { await acts.stop(); await acts.start(taskId!); })}>{l("Basculer ici", "Switch here")}</button>}
            </>
          ) : (
            <>
              <span className="text-muted">{l("Chrono arrêté", "Timer stopped")}</span>{short && <span className="text-xs text-muted"> · {l(...SHORT_NOTICE)}</span>}<span className="flex-1" />
              {editable && t.status !== "done" && <button className="btn btn-primary" onClick={() => void act(async () => { await acts.start(taskId!); })}>{l("Démarrer le chrono", "Start the timer")}</button>}
            </>
          )}
          <button className="btn !py-1 text-xs" onClick={() => setAddTime(true)}><Plus size={13} />{l("Ajouter du temps", "Add time")}</button>
          <label className="flex w-full items-center gap-2 text-xs text-muted"><input type="checkbox" className="h-3.5 w-3.5 accent-[var(--brand)]" checked={auto} onChange={(e) => { setAuto(e.target.checked); setAutoStartPref(e.target.checked); }} />{l("Démarrer le chrono à l'ouverture d'une tâche", "Start the timer when I open a task")}</label>
        </div>
      )}
      {pendingHere.length > 0 && (
        <div className="glass-flat mb-4 p-3 text-sm">
          <div className="mb-2 font-medium">{l("Temps à saisir", "Time to log")}</div>
          {pendingHere.map((sg) => (
            <div key={sg.id} className="mb-1 flex items-center gap-2"><span>{minLabel(sg.minutes)} · {fmtDate(sg.startedAt, loc)}</span><span className="flex-1" />
              <button className="btn !py-1 text-xs" onClick={() => setLog({ segmentId: sg.id, minutes: sg.minutes, title: t!.title, clientId: t!.clientId, clientName: t!.clientName })}>{l("Saisir", "Log")}</button>
              </div>))}
        </div>
      )}
      <fieldset disabled={!editable} className="min-w-0 border-0 p-0">
        <FormFields fields={fields.slice(0, 2)} values={form} onChange={setValues} errors={fe.errors} onEdit={fe.clear} />
        <div className="mb-5">
          <h3 className="mb-2 text-sm font-semibold">{l("Points à faire", "Bullet points")}{t ? ` (${t.checklist.filter((c) => c.done).length}/${t.checklist.length})` : draftItems.length ? ` (${draftItems.length})` : ""}</h3>
          <ul className="mb-2 space-y-1.5">
            {t ? t.checklist.map((c, ci) => (
              <li key={c.id} className="flex items-center gap-2 text-sm" draggable={editable} onDragStart={() => setDragId(c.id)} onDragOver={(e) => { if (dragId) e.preventDefault(); }}
                onDrop={() => { if (dragId) moveItem(t.checklist.findIndex((x) => x.id === dragId), ci); setDragId(null); }} onDragEnd={() => setDragId(null)}>
                {editable && <span className="cursor-grab text-muted" aria-hidden="true"><GripVertical size={14} /></span>}
                <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={c.done} disabled={!editable} onChange={(e) => void act(() => api(`/api/tasks/checklist/${c.id}`, { method: "PATCH", body: { done: e.target.checked } }))} />
                <span className={c.done ? "text-muted line-through" : ""}>{c.text}</span>
                <span className="ml-auto inline-flex items-center gap-0.5">
                  {taskId && <TagPicker taskId={taskId} assignee={{ id: c.assigneeUserId ?? null, name: c.assigneeName ?? null }} disabled={!editable} onPick={(userId) => void act(() => api(`/api/tasks/checklist/${c.id}/assignee`, { method: "PUT", body: { userId } }))} />}
                  {editable && <><button type="button" className="p-1 text-muted hover:text-brand-text disabled:opacity-30" disabled={ci === 0} onClick={() => moveItem(ci, ci - 1)} aria-label={l("Monter ce point", "Move point up")}><ArrowUp size={14} /></button>
                  <button type="button" className="p-1 text-muted hover:text-brand-text disabled:opacity-30" disabled={ci === t.checklist.length - 1} onClick={() => moveItem(ci, ci + 1)} aria-label={l("Descendre ce point", "Move point down")}><ArrowDown size={14} /></button></>}
                </span>
                {editable && <button type="button" className="text-muted hover:text-danger" onClick={() => void act(() => api(`/api/tasks/checklist/${c.id}`, { method: "DELETE" }))} aria-label="delete"><Trash2 size={13} /></button>}
              </li>
            )) : draftItems.map((text, i) => (
              <li key={i} className="flex items-center gap-2 text-sm"><span className="text-muted">•</span><span>{text}</span>
                <button type="button" className="ml-auto text-muted hover:text-danger" onClick={() => setDraftItems(draftItems.filter((_, j) => j !== i))} aria-label="delete"><Trash2 size={13} /></button></li>
            ))}
          </ul>
          {editable && (
            <div className="flex gap-2">
              <input className="input" placeholder={l("Ajouter un point… (Entrée pour valider)", "Add a point… (Enter to add)")} value={newItem} onChange={(e) => setNewItem(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addItems(); } }} />
              <button type="button" className="btn" onClick={() => void addItems()} aria-label={l("Ajouter", "Add")}><Plus size={15} /></button>
            </div>)}
        </div>
        <FormFields fields={fields.slice(2)} values={form} onChange={setValues} errors={fe.errors} onEdit={fe.clear} />
        {(editable || form.taskType === "impot") && Boolean(links.data?.length) && (
          <div className="mb-4"><span className="label">{l("Personnes liées", "Linked persons")}</span>
            <div className="flex flex-wrap items-center gap-2">{links.data!.map((k) => (
              <span key={k.id} className="inline-flex items-center gap-1">
                {editable ? <button type="button" className="chip cursor-pointer" title={l("Mettre cette tâche sur ce client", "Move this task to this client")} onClick={() => setValues({ ...form, clientId: k.clientId })}>{k.name} · {kindLabel(k.kind, k.label)}</button> : <span className="chip">{k.name} · {kindLabel(k.kind, k.label)}</span>}
                <a href={`/clients/${k.clientId}`} target="_blank" rel="noreferrer" className="text-xs" aria-label={l("Ouvrir le client dans un nouvel onglet", "Open the client in a new tab")}>{l("ouvrir", "open")}</a>
              </span>))}</div></div>)}
        {!form.clientId && <p role="alert" className="mt-1 text-sm text-danger">{l("Choisissez un client", "Choose a client")}{t ? l(" : cette tâche n'a pas de client, assignez-en un.", ": this task has no client, please assign one.") : ""}</p>}
        <div className="mb-4"><span className="label">{l("Assignée à", "Assigned to")}{resourceId && <span className="ml-2 text-xs font-normal text-muted">{l("Personne ressource du client", "Client resource person")}</span>}</span>
          <div className="flex flex-wrap gap-2">{users.data?.map((u) => {
            const on = selAssignees.includes(u.id);
            return <button key={u.id} type="button" aria-pressed={on} disabled={!editable} className="chip cursor-pointer" onClick={() => setAssigneeIds(on ? selAssignees.filter((x) => x !== u.id) : [...selAssignees, u.id])} style={on ? { background: "linear-gradient(135deg, var(--brand-fill), var(--brand-2-fill))", color: "#fff", borderColor: "transparent" } : undefined}>{u.name}</button>;
          })}</div></div>
        {form.visibility === "selected" && (
          <div className="mb-4"><span className="label">{l("Personnes qui peuvent voir cette tâche", "People who can see this task")}</span>
            <div className="flex flex-wrap gap-2">{users.data?.map((u) => {
              const on = selViewers.includes(u.id);
              return <button key={u.id} type="button" aria-pressed={on} className="chip cursor-pointer" onClick={() => setViewerIds(on ? selViewers.filter((x) => x !== u.id) : [...selViewers, u.id])} style={on ? { background: "linear-gradient(135deg, var(--brand-fill), var(--brand-2-fill))", color: "#fff", borderColor: "transparent" } : undefined}>{u.name}</button>;
            })}</div></div>
        )}
        <details className="mb-4"><summary className="cursor-pointer text-sm text-muted">{l("Récurrence", "Recurrence")}{form.recEvery ? ` · ${form.recEvery} ${form.recUnit}` : ""}</summary>
          <div className="mt-3"><FormFields fields={recFields} values={form} onChange={setValues} errors={fe.errors} onEdit={fe.clear} /></div>
        </details>
      </fieldset>

      {t && (
        <>
          {t.subtasks.length > 0 && <><h3 className="mb-2 text-sm font-semibold">{l("Sous-tâches", "Sub-tasks")}</h3><ul className="mb-4 space-y-1 text-sm">{t.subtasks.map((s) => <li key={s.id}><Chip tone={s.status === "done" ? "ok" : "off"}>{s.status}</Chip> {s.title}</li>)}</ul></>}

          <h3 className="mb-2 mt-6 text-sm font-semibold">{l("Notes", "Notes")}</h3>
          <ul className="mb-3 space-y-2.5">{t.notes.map((n) => <li key={n.id} className="glass-flat p-3 text-sm leading-relaxed" style={n.audience === "client" ? { borderLeft: "3px solid var(--brand-2)" } : undefined}><div className="mb-0.5 flex items-center gap-2 text-xs text-muted">{n.userName} · {fmtDate(n.createdAt, loc)}<Chip tone={n.audience === "client" ? "warn" : "off"}>{n.audience === "client" ? l("Visible par le client", "Visible to client") : l("Interne", "Internal")}</Chip></div><div className="whitespace-pre-wrap">{n.audience === "internal" ? <NoteBody body={n.body} mentions={n.mentions ?? []} /> : n.body}</div></li>)}</ul>
          <form className="mb-4 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (newNote.trim()) void act(async () => { await api(`/api/tasks/${taskId}/notes`, { body: { body: newNote.trim(), audience, mentions: audience === "internal" ? noteMentions.filter((m) => newNote.includes(`@${m.name}`)).map((m) => m.id) : [] } }); setNewNote(""); setNoteMentions([]); }); }}>
            <select className="input !w-auto" value={audience} onChange={(e) => setAudience(e.target.value as "internal" | "client")} aria-label={l("Destinataire du commentaire", "Comment audience")}><option value="internal">{l("Commentaire interne", "Internal comment")}</option><option value="client">{l("Commentaire au client", "Comment to the client")}</option></select>
            <MentionInput taskId={taskId!} enabled={audience === "internal"} value={newNote} onChange={setNewNote} mentions={noteMentions} onMentions={setNoteMentions} placeholder={audience === "client" ? l("Écrire au client…", "Write to the client…") : l("Note interne… (@ pour mentionner un collègue)", "Internal note… (@ to mention a colleague)")} /><button className="btn"><Plus size={15} /></button></form>

          {t.kind === "continuous" && (
            <div className="glass-flat mb-4 flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <span>{l("Tâche continue : revient tous les", "Continuous task: comes back every")} <b>{t.remindEveryDays ?? 7}</b> {l("jours", "days")}{t.lastCheckedOn ? ` · ${l("vérifiée le", "last checked")} ${fmtDate(t.lastCheckedOn, loc)}` : ""}</span>
              {editable && <button className="btn" onClick={() => void act(() => api(`/api/pipeline/tasks/${taskId}/check`, { body: {} }))}>{l("Je l'ai vérifiée", "I checked it")}</button>}
            </div>)}

          <h3 className="mb-2 mt-6 text-sm font-semibold">{l("Fichiers", "Files")}</h3>
          <Files taskId={taskId!} editable={editable} />

          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">{l("Temps saisi par l'équipe", "Time logged by the team")}{timer.enabled && <button type="button" className="btn !py-0.5 text-xs font-normal" onClick={() => setAddTime(true)}><Plus size={12} />{l("Ajouter du temps", "Add time")}</button>}</h3>
          {!t.timeEntries.length ? <p className="mb-4 text-xs text-muted">{l("Aucune entrée de temps sur cette tâche.", "No time entries on this task.")}</p> : (
            <div className="mb-4 overflow-x-auto">
              <table className="w-full text-sm">
                <tbody>{t.timeEntries.map((e) => (
                  <tr key={e.id} className={`border-b border-white/5 align-top ${isTimeAdmin ? "cursor-pointer hover:bg-black/5" : ""}`} onClick={isTimeAdmin ? () => setPickEntry(e) : undefined}><td className="py-1.5 pr-3 whitespace-nowrap text-muted">{fmtDate(e.workDate, loc)}</td><td className="py-1.5 pr-3 whitespace-nowrap">{e.userName}</td>
                    <td className="py-1.5 pr-3 text-muted">{e.description || "—"}{e.billable != null && <> <Chip tone={e.billable ? "ok" : "off"}>{e.billable ? l("Facturable", "Billable") : l("Non facturable", "Not billable")}</Chip></>}</td>
                    <td className="py-1.5 whitespace-nowrap text-right">{minLabel(e.minutes)}{e.invoiced && <> <Chip tone="off">{l("Facturé", "Invoiced")}</Chip></>}</td>
                    <td className="py-1.5 pl-2 whitespace-nowrap text-right" onClick={(ev) => ev.stopPropagation()}>{e.editable && <span className="inline-flex gap-1">
                      <button type="button" className="text-muted hover:text-[var(--fg)]" onClick={() => setEditEntry(e)} aria-label={l("Modifier le temps", "Edit time")} title={l("Modifier", "Edit")}><Pencil size={13} /></button>
                      <button type="button" className="text-muted hover:text-danger" onClick={() => { if (window.confirm(l("Supprimer cette entrée de temps ?", "Delete this time entry?"))) void act(() => api(`/api/time/entries/${e.id}`, { method: "DELETE" })); }} aria-label={l("Supprimer le temps", "Delete time")} title={l("Supprimer", "Delete")}><Trash2 size={13} /></button>
                    </span>}</td></tr>
                ))}</tbody>
                <tfoot><tr><td colSpan={3} className="pt-2 text-right text-xs text-muted">{l("Total", "Total")}</td><td className="pt-2 text-right font-semibold whitespace-nowrap">{minLabel(t.timeEntries.reduce((a, e) => a + e.minutes, 0))}</td><td /></tr></tfoot>
              </table>
            </div>)}
        </>
      )}

      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex justify-between gap-2">
        {t && editable ? <button className="btn btn-danger" onClick={() => { if (window.confirm(l("Supprimer cette tâche ?", "Delete this task?"))) void api(`/api/tasks/${taskId}`, { method: "DELETE" }).then(async () => { await refresh(); onClose(); }).catch((e) => setError(errMsg(e, l("Erreur", "Error")))); }}><Trash2 size={15} />{l("Supprimer", "Delete")}</button> : <span />}
        <div className="flex gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button>{editable && <button className="btn btn-primary" disabled={busy || !String(form.title ?? "").trim() || !form.clientId} onClick={() => void save()}>{l("Enregistrer", "Save")}</button>}</div>
      </div>
      {log && <LogTimeDialog seg={log} onClose={() => { setLog(null); void acts.refresh(); void detail.refetch(); }} />}
      {addTime && t && <AddTimeDialog task={{ id: t.id, title: t.title, clientId: t.clientId }} onClose={() => { setAddTime(false); void acts.refresh(); void detail.refetch(); }} />}
      {impact && taskId && (
        <Modal title={l("Changer le client de la tâche ?", "Change the task's client?")} onClose={() => setImpact(null)}>
          <p className="mb-3 text-sm">{l(`Le temps de cette tâche suit le nouveau client : ${impact.movable} entrée(s) déplacée(s).`, `The task's time follows the new client: ${impact.movable} entr${impact.movable === 1 ? "y" : "ies"} moved.`)}</p>
          {impact.billed > 0 && <p role="alert" className="mb-3 text-sm text-warn">{l(`Attention : ${impact.billed} entrée(s) déjà sur une facture (brouillon ou envoyée) ne seront pas déplacées et resteront sur l'ancien client.`, `Warning: ${impact.billed} entr${impact.billed === 1 ? "y" : "ies"} already on an invoice (draft or sent) will not be moved and stay with the previous client.`)}</p>}
          <div className="flex justify-end gap-2"><button className="btn" onClick={() => setImpact(null)}>{l("Annuler", "Cancel")}</button><button className="btn btn-primary" onClick={() => { clientOk.current = true; setImpact(null); void save(); }}>{l("Confirmer le changement", "Confirm the change")}</button></div>
        </Modal>)}
      {mergeOpen && taskId && t && <MergeTasksDialog initial={[t]} keepId={t.id} search onClose={() => setMergeOpen(false)} onDone={async () => { setMergeOpen(false); await refresh(); }} />}
      {changeClient && taskId && t && <ChangeClientDialog taskId={taskId} fromId={t.clientId} fromName={t.clientName} onClose={() => setChangeClient(false)} onDone={async () => { setChangeClient(false); await refresh(); }} />}
      {pickEntry && <AdminEntryDialog entry={pickEntry} onClose={() => setPickEntry(null)} onEdit={() => { setEditEntry(pickEntry); setPickEntry(null); }} onDeleted={async () => { setPickEntry(null); await refresh(); }} />}
      {editEntry && <EditTimeDialog entry={editEntry} onClose={() => { setEditEntry(null); void detail.refetch(); }} />}
      {closeDialog}
      {closing && (
        <Modal title={l("Du temps n'est pas saisi", "Some time is not logged")} onClose={() => setClosing(false)}>
          <p className="mb-4 text-sm text-muted">{runHere ? l("Le chrono tourne encore sur cette tâche. ", "The timer is still running on this task. ") : ""}{pendingHere.length > 0 ? l(`Il reste ${minLabel(pendingHere.reduce((a, x) => a + x.minutes, 0))} à saisir.`, `${minLabel(pendingHere.reduce((a, x) => a + x.minutes, 0))} left to log.`) : ""}</p>
          <div className="flex flex-col gap-2">
            <button className="btn btn-primary" onClick={() => void act(async () => { setClosing(false); if (runHere) setLog(await acts.stop()); else if (pendingHere[0]) setLog({ segmentId: pendingHere[0].id, minutes: pendingHere[0].minutes, title: t!.title, clientId: t!.clientId, clientName: t!.clientName }); })}>{l("Saisir le temps maintenant", "Log the time now")}</button>
            <button className="btn" onClick={() => void act(async () => { if (runHere) await acts.stop(); closeOk.current = true; setClosing(false); await save(); })}>{l("Terminer et saisir le temps plus tard", "Complete and log the time later")}</button>
            <button className="btn" onClick={() => setClosing(false)}>{l("Annuler", "Cancel")}</button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

const b64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.onerror = () => rej(new Error("read")); r.readAsDataURL(f); });

/** Files on a task (5 MB each, 20 at most). Click one to preview it in a window (with Download and Print); the e-mail a task came from is one of them. */
function Files({ taskId, editable }: { taskId: string; editable: boolean }) {
  const l = useL();
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const [view, setView] = useState<TaskFile | null>(null);
  const q = useQuery({ queryKey: ["task-files", taskId], queryFn: () => api<TaskFile[]>(`/api/pipeline/tasks/${taskId}/files`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["task-files", taskId] });
  const upload = async (f: File) => {
    setError("");
    try {
      if (f.size > 5 * 1024 * 1024) throw new Error(l("Le fichier dépasse 5 Mo.", "The file is over 5 MB."));
      await api(`/api/pipeline/tasks/${taskId}/files`, { body: { name: f.name, type: f.type || undefined, data: await b64(f) } });
      await refresh();
    } catch (e) { setError(errMsg(e)); }
  };
  return (
    <div className="mb-5">
      {!q.data?.length ? <p className="mb-2 text-xs text-muted">{l("Aucun fichier.", "No files.")}</p> : (
        <ul className="mb-3 space-y-1.5">{q.data.map((f) => (
          <li key={f.id} className="glass-flat flex items-center gap-3 p-2.5 text-sm">
            <FileText size={17} className="shrink-0 text-muted" />
            <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" title={l("Aperçu", "Preview")} onClick={() => setView(f)}>{f.name}</button>
            <span className="hidden shrink-0 text-xs text-muted sm:inline">{Math.max(1, Math.round(f.size / 1024))} KB · {f.byName}</span>
            <button type="button" className="btn !p-1.5" title={l("Aperçu", "Preview")} aria-label={l("Aperçu", "Preview")} onClick={() => setView(f)}><Eye size={14} /></button>
            <a className="btn !p-1.5" title={l("Télécharger", "Download")} aria-label={l("Télécharger", "Download")} href={`/api/pipeline/files/${f.id}`}><Download size={14} /></a>
            {editable && <button className="text-muted hover:text-danger" aria-label="remove file" onClick={() => { setError(""); void api(`/api/pipeline/files/${f.id}`, { method: "DELETE" }).then(refresh).catch((e) => setError(errMsg(e))); }}><Trash2 size={14} /></button>}</li>))}</ul>)}
      {editable && <input type="file" className="input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />}
      {error && <p role="alert" className="mt-1 text-sm text-danger">{error}</p>}
      {view && <FilePreview name={view.name} url={`/api/pipeline/files/${view.id}`} onClose={() => setView(null)} />}
    </div>
  );
}

/** Administrator: one time entry of anyone, with Modifier / Supprimer. A deletion is confirmed first and audited; an invoiced entry is refused with the reason and the way out (credit note). */
function AdminEntryDialog({ entry, onClose, onEdit, onDeleted }: { entry: TaskTimeEntry; onClose: () => void; onEdit: () => void; onDeleted: () => Promise<void> }) {
  const l = useL();
  const loc = useLocale();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const del = async () => {
    setBusy(true); setError("");
    try { await api(`/api/time/entries/${entry.id}`, { method: "DELETE" }); await onDeleted(); }
    catch (e) { setError(errMsg(e)); setConfirming(false); } finally { setBusy(false); }
  };
  return (
    <Modal title={l("Entrée de temps", "Time entry")} onClose={onClose}>
      <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">{l("Employé", "Employee")}</dt><dd>{entry.userName}</dd>
        <dt className="text-muted">{l("Date", "Date")}</dt><dd>{fmtDate(entry.workDate, loc)}</dd>
        <dt className="text-muted">{l("Durée", "Duration")}</dt><dd className="font-semibold">{minLabel(entry.minutes)}</dd>
        <dt className="text-muted">{l("Description", "Description")}</dt><dd>{entry.description || "—"}</dd>
      </dl>
      {entry.invoiced ? (
        <p role="alert" className="mb-4 rounded-lg border border-warn/40 p-3 text-sm text-warn">{l("Ce temps est déjà facturé : il figure sur une facture et ne peut être ni modifié ni supprimé, sinon la facture ne correspondrait plus au temps saisi. Pour corriger le montant, créez une note de crédit sur cette facture (Comptabilité, Factures).", "This time is already invoiced: it is on an invoice and can be neither changed nor deleted, otherwise the invoice would no longer match the time logged. To correct the amount, create a credit note on that invoice (Accounting, Invoices).")}</p>
      ) : confirming ? (
        <p role="alert" className="mb-4 rounded-lg border border-danger/40 p-3 text-sm">{l(`Supprimer ${minLabel(entry.minutes)} saisies par ${entry.userName} le ${fmtDate(entry.workDate, loc)} ? Le temps est retiré de sa feuille de temps et des éléments à facturer. L'action est inscrite au journal d'audit (qui, quoi, quand, durée supprimée).`, `Delete ${minLabel(entry.minutes)} logged by ${entry.userName} on ${fmtDate(entry.workDate, loc)}? The time is removed from their timesheet and from the items to bill. The action is recorded in the audit log (who, what, when, deleted duration).`)}</p>
      ) : null}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button>
        {!entry.invoiced && !confirming && <><button className="btn" onClick={onEdit}><Pencil size={14} />{l("Modifier", "Edit")}</button><button className="btn btn-danger" onClick={() => setConfirming(true)}><Trash2 size={14} />{l("Supprimer", "Delete")}</button></>}
        {!entry.invoiced && confirming && <><button className="btn" onClick={() => setConfirming(false)}>{l("Annuler", "Cancel")}</button><button className="btn btn-danger" disabled={busy} onClick={() => void del()}><Trash2 size={14} />{l("Confirmer la suppression", "Confirm deletion")}</button></>}
      </div>
    </Modal>
  );
}

/** "Changer de client": search, pick, then a confirmation that says how much time follows and what is already invoiced and stays. */
function ChangeClientDialog({ taskId, fromId, fromName, onClose, onDone }: { taskId: string; fromId: string | null; fromName: string | null; onClose: () => void; onDone: () => Promise<void> }) {
  const l = useL();
  const clients = useClients();
  const [q, setQ] = useState("");
  const [to, setTo] = useState<{ id: string; name: string } | null>(null);
  const [impact, setImpact] = useState<null | { total: number; movable: number; billed: number }>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const list = (clients.data ?? []).filter((c) => c.id !== fromId && c.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 50);
  const pick = async (c: { id: string; name: string }) => {
    setError(""); setBusy(true);
    try { setImpact(await api(`/api/tasks/${taskId}/client-change-impact?to=${c.id}`)); setTo(c); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  const confirm = async () => {
    if (!to) return;
    setBusy(true); setError("");
    try {
      const res = await api<{ warning?: { code: string; count: number } }>(`/api/tasks/${taskId}`, { method: "PATCH", body: { clientId: to.id } });
      if (res?.warning?.code === "billed_time_not_moved") window.alert(l(`${res.warning.count} entrée(s) de temps déjà facturée(s) sont restées sur l'ancien client.`, `${res.warning.count} time entr${res.warning.count > 1 ? "ies" : "y"} already invoiced stayed with the previous client.`));
      await onDone();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={l("Changer de client", "Change client")} onClose={onClose}>
      {!to ? <>
        <input className="input mb-2" autoFocus placeholder={l("Rechercher un client…", "Search clients…")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={l("Rechercher un client", "Search clients")} />
        <ul className="mb-3 max-h-64 overflow-auto">{list.map((c) => <li key={c.id}><button type="button" disabled={busy} className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-black/5" onClick={() => void pick(c)}>{c.name}</button></li>)}
          {!list.length && <li className="px-2 py-1.5 text-sm text-muted">{l("Aucun client trouvé.", "No client found.")}</li>}</ul>
      </> : <>
        <p className="mb-3 text-sm">{l("Déplacer cette tâche de", "Move this task from")} <b>« {fromName ?? "—"} »</b> {l("vers", "to")} <b>« {to.name} »</b> ?</p>
        {impact && impact.movable > 0 && <p className="mb-3 text-sm">{l(`Le temps pas encore facturé (${impact.movable} entrée(s), à approuver ou à facturer) suit la tâche et sera facturé à « ${to.name} ».`, `Time not yet invoiced (${impact.movable} entr${impact.movable === 1 ? "y" : "ies"}, to approve or to bill) follows the task and will be billed to "${to.name}".`)}</p>}
        {impact && impact.billed > 0 && <p role="alert" className="mb-3 rounded-lg border border-warn/40 p-3 text-sm text-warn">{l(`Attention : ${impact.billed} entrée(s) de temps déjà facturée(s) restent sur la facture d'origine, au client « ${fromName ?? "—"} ». Pour les corriger, utilisez une note de crédit.`, `Warning: ${impact.billed} time entr${impact.billed === 1 ? "y" : "ies"} already invoiced stay on the original invoice, with "${fromName ?? "—"}". Use a credit note to correct them.`)}</p>}
        <p className="mb-3 text-xs text-muted">{l("Le changement est inscrit dans l'historique de la tâche et au journal d'audit.", "The change is recorded in the task history and in the audit log.")}</p>
      </>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={to ? () => { setTo(null); setImpact(null); } : onClose}>{to ? l("Retour", "Back") : l("Annuler", "Cancel")}</button>
        {to && <button className="btn btn-primary" disabled={busy} onClick={() => void confirm()}>{l("Confirmer le changement", "Confirm the change")}</button>}</div>
    </Modal>
  );
}
