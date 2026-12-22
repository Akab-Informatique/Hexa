import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Pause, Play, Square } from "lucide-react";
import { MIN_TIMER_SECONDS } from "@hexa/shared";
import { api, ApiError, sharedText } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { todayISO, useL } from "../../lib/l";
import { errCode, errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";

export interface Running { taskId: string; title: string; clientId: string | null; clientName: string | null; startedAt: string; pausedAt?: string | null }
export interface TimerState { running: Running | null; pendingCount: number; pendingMinutes: number; now: string }
/** What the stop endpoint says when the stretch was shorter than MIN_TIMER_SECONDS: nothing was recorded. */
export interface Discarded { discarded: true; taskId: string; seconds: number }
export const SHORT_NOTICE: [string, string] = ["Moins de 5 min : non enregistré", "Under 5 min: not recorded"];
export interface Stopped { segmentId: string; entryId?: string; taskId?: string; minutes: number; title: string; clientId: string | null; clientName: string | null }
export interface Pending { id: string; taskId: string; startedAt: string; minutes: number; title: string; clientId: string | null; clientName: string | null }
/** A time entry as listed in a task: billable is null for other people's entries; editable = the owner can still change or delete it. */
export interface TaskTimeEntry { id: string; workDate: string; minutes: number; description: string; userName: string; mine: boolean; billable: boolean | null; hasClient: boolean; editable: boolean; invoiced?: boolean }

const TIME_ERRORS: Record<string, [string, string]> = {
  timesheet_locked: ["Cette entrée n'est plus modifiable (semaine envoyée ou approuvée). Le temps reste dans votre feuille de temps.", "This entry can no longer be edited (week sent or approved). The time stays in your timesheet."],
  timer_entry_locked: ["Cette entrée n'est plus modifiable (semaine envoyée ou approuvée).", "This entry can no longer be changed (week sent or approved)."],
  entry_invoiced: ["Ce temps est déjà facturé : il ne peut plus être modifié.", "This time is already invoiced and can no longer be changed."],
  entry_billed: ["Ce temps est déjà approuvé ou exclu dans les éléments à facturer : il ne peut plus être modifié.", "This time was already approved or excluded in the items to bill and can no longer be changed."],
  day_total_exceeded: ["Le total de cette journée dépasserait 24 h.", "The total for this day would exceed 24 h."],
  already_logged: ["Ce temps est déjà saisi.", "This time is already logged."],
};

/** Billable or not, as two clear buttons. Without a client there is nobody to bill: only "Non facturable". */
function BillableChoice({ value, onChange, hasClient }: { value: boolean; onChange: (v: boolean) => void; hasClient: boolean }) {
  const l = useL();
  const opt = (v: boolean, label: string) => {
    const on = (hasClient ? value : false) === v;
    return <button type="button" aria-pressed={on} disabled={v && !hasClient} onClick={() => onChange(v)} className="btn flex-1 justify-center !py-1.5 text-sm disabled:opacity-40"
      style={on ? { background: "linear-gradient(135deg, var(--brand-fill), var(--brand-2-fill))", color: "#fff", borderColor: "transparent" } : undefined}>{label}</button>;
  };
  return (
    <div className="mb-3"><span className="label">{l("Facturation", "Billing")}</span>
      <div className="flex gap-2" role="group" aria-label={l("Facturation", "Billing")}>{opt(true, l("Facturable", "Billable"))}{opt(false, l("Non facturable", "Not billable"))}</div>
      {!hasClient && <p className="mt-1 text-xs text-muted">{l("Aucun client sur la tâche : ce temps ne peut pas être facturé.", "No client on the task: this time cannot be billed.")}</p>}
    </div>
  );
}

/** "+ Ajouter du temps": a manual timesheet entry on the task, any duration, no timer and no 5-minute minimum. Minutes or h:mm. */
export function AddTimeDialog({ task, onClose }: { task: { id: string; title: string; clientId: string | null }; onClose: () => void }) {
  const l = useL();
  const [day, setDay] = useState(todayISO());
  const [dur, setDur] = useState("");
  const [desc, setDesc] = useState(task.title);
  const [billable, setBillable] = useState(Boolean(task.clientId));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const parse = (v: string): number => {
    const t = v.trim().replace(",", ".");
    const hm = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
    return /^\d+$/.test(t) ? Number(t) : NaN;
  };
  const minutes = parse(dur);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 && desc.trim().length > 0;
  const save = async () => {
    setBusy(true); setError("");
    try {
      await api("/api/time/entries", { body: { workDate: day, typeKey: "work", minutes, taskId: task.id, clientId: task.clientId, description: desc.trim(), billable: task.clientId ? billable : false } });
      onClose();
    } catch (e) { const c = errCode(e); setError(TIME_ERRORS[c] ? l(...TIME_ERRORS[c]!) : sharedText(c, l)); } finally { setBusy(false); }
  };
  return (
    <Modal title={l("Ajouter du temps", "Add time")} onClose={onClose}>
      <label className="mb-3 block"><span className="label">{l("Date", "Date")}</span><input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} /></label>
      <label className="mb-3 block"><span className="label">{l("Durée (minutes ou h:mm)", "Duration (minutes or h:mm)")}</span><input className="input" autoFocus placeholder="45 ou 1:30" value={dur} onChange={(e) => setDur(e.target.value)} /></label>
      <label className="mb-3 block"><span className="label">{l("Qu'avez-vous fait ?", "What did you do?")}</span><textarea className="input min-h-[70px]" value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={1000} /></label>
      <BillableChoice value={billable} onChange={setBillable} hasClient={Boolean(task.clientId)} />
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>{l("Annuler", "Cancel")}</button><button className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}>{l("Ajouter", "Add")}</button></div>
    </Modal>
  );
}

/** Pencil on a task's time entry: change what was done, the minutes and whether it is billed. */
export function EditTimeDialog({ entry, onClose }: { entry: TaskTimeEntry; onClose: () => void }) {
  const l = useL();
  const [desc, setDesc] = useState(entry.description);
  const [minutes, setMinutes] = useState(String(entry.minutes));
  const [billable, setBillable] = useState(Boolean(entry.billable));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = desc.trim().length > 0 && minutes.trim() !== "" && Number.isInteger(Number(minutes)) && Number(minutes) >= 0 && Number(minutes) <= 1440;
  const save = async () => {
    setBusy(true); setError("");
    try {
      await api(`/api/time/entries/${entry.id}`, { method: "PATCH", body: { description: desc.trim(), minutes: Number(minutes), billable: entry.hasClient ? billable : false } });
      onClose();
    } catch (e) { const c = errCode(e); setError(TIME_ERRORS[c] ? l(...TIME_ERRORS[c]!) : sharedText(c, l)); } finally { setBusy(false); }
  };
  return (
    <Modal title={l("Modifier le temps", "Edit time")} onClose={onClose}>
      <label className="mb-3 block"><span className="label">{l("Qu'avez-vous fait ?", "What did you do?")}</span><textarea className="input min-h-[84px]" autoFocus value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={1000} /></label>
      <label className="mb-3 block"><span className="label">{l("Minutes", "Minutes")}</span><input className="input" type="number" min={0} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} /><span className="mt-1 block text-xs text-muted">{l("0 = ne pas enregistrer ce temps", "0 = do not record this time")}</span></label>
      <BillableChoice value={billable} onChange={setBillable} hasClient={entry.hasClient} />
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>{l("Annuler", "Cancel")}</button><button className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}>{l("Enregistrer", "Save")}</button></div>
    </Modal>
  );
}

const AUTO_KEY = "hexa.timer.auto";
export const autoStartPref = (): boolean => { try { return localStorage.getItem(AUTO_KEY) !== "0"; } catch { return true; } };
export const setAutoStartPref = (on: boolean) => { try { localStorage.setItem(AUTO_KEY, on ? "1" : "0"); } catch { /* ignore */ } };

export const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
/** Message when closing a task stopped a timer whose time could not be saved (the task closes anyway). */
export const timerLostMsg = (minutes: number, l: (fr: string, en: string) => string) =>
  l(`Le chrono a été arrêté ; ${minutes} min n'ont pas pu être enregistrées (semaine envoyée).`, `The timer was stopped; ${minutes} min could not be saved (week already sent).`);
/** After a task PATCH: the bottom bar must drop a stopped timer at once, and a lost-time warning is shown. */
export async function afterTaskPatch(qc: { invalidateQueries: (o: { queryKey: unknown[] }) => Promise<unknown> }, res: { warning?: { code: string; minutes?: number } } | null | undefined, l: (fr: string, en: string) => string) {
  await qc.invalidateQueries({ queryKey: ["task-timer"] });
  if (res?.warning?.code === "timer_stopped_not_saved") window.alert(timerLostMsg(res.warning.minutes ?? 0, l));
}
export type TimerAction = "save" | "discard";

/**
 * PATCH a task; when it closes a task on which MY timer runs, first ask whether to save that time ("Enregistrer et fermer" /
 * "Fermer sans enregistrer" / "Annuler"). Asked before the request when the timer query already shows my timer here, and again on the
 * server's 409 timer_running_confirm (safety net). Resolves to the answer, or null when the person cancelled (nothing was changed).
 * Render `dialog` once in the screen. Refreshes the bottom bar and shows the lost-time warning like afterTaskPatch.
 */
export function useTaskPatch() {
  const l = useL();
  const qc = useQueryClient();
  const [ask, setAsk] = useState<{ minutes: number } | null>(null);
  const resolver = useRef<((a: TimerAction | null) => void) | null>(null);
  const confirmClose = useCallback((minutes: number) => new Promise<TimerAction | null>((resolve) => { resolver.current?.(null); resolver.current = resolve; setAsk({ minutes }); }), []);
  const answer = (a: TimerAction | null) => { const r = resolver.current; resolver.current = null; setAsk(null); r?.(a); };
  const patchTask = useCallback(async <R extends { warning?: { code: string; count?: number; minutes?: number } }>(taskId: string, body: Record<string, unknown>): Promise<R | null> => {
    let action: TimerAction | undefined;
    if (body.status === "done") {
      const st = qc.getQueryData<TimerState>(["task-timer"]);
      const run = st?.running;
      if (run && run.taskId === taskId) {
        const end = run.pausedAt ? Date.parse(run.pausedAt) : Date.now() + (Date.parse(st.now) - Date.now());
        const sec = (end - Date.parse(run.startedAt)) / 1000;
        if (sec >= MIN_TIMER_SECONDS) { const a = await confirmClose(Math.max(1, Math.ceil(sec / 60))); if (!a) return null; action = a; }
      }
    }
    for (;;) {
      try {
        const res = await api<R>(`/api/tasks/${taskId}`, { method: "PATCH", body: action ? { ...body, timerAction: action } : body });
        await afterTaskPatch(qc, res, l);
        return res;
      } catch (e) {
        if (e instanceof ApiError && e.code === "timer_running_confirm" && !action) {
          const m = (e.body as { minutes?: number } | null)?.minutes ?? 0;
          const a = await confirmClose(m);
          if (!a) { await qc.invalidateQueries({ queryKey: ["task-timer"] }); return null; }
          action = a; continue;
        }
        throw e;
      }
    }
  }, [qc, l, confirmClose]);
  const dialog: ReactNode = ask && (
    <Modal title={l("Un chrono est en cours", "A timer is running")} onClose={() => answer(null)}>
      <p className="mb-4 text-sm text-muted">{l(`${ask.minutes} min sont en cours sur cette tâche. Voulez-vous enregistrer ce temps avant de fermer ?`, `${ask.minutes} min are running on this task. Do you want to save this time before closing?`)}</p>
      <div className="flex flex-col gap-2">
        <button className="btn btn-primary justify-center" onClick={() => answer("save")}>{l("Enregistrer et fermer", "Save and close")}</button>
        <button className="btn btn-danger justify-center" onClick={() => answer("discard")}>{l("Fermer sans enregistrer", "Close without saving")}</button>
        <button className="btn justify-center" onClick={() => answer(null)}>{l("Annuler", "Cancel")}</button>
      </div>
    </Modal>
  );
  return { patchTask, dialog };
}
export const minLabel = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : `${m} min`);

/** The server owns the timer (it survives closing a task or leaving the page); this reads it and keeps a ticking clock. */
export function useTimerState() {
  const { can } = useAuth();
  const enabled = can("mytools.timesheet.use", "mytools.timesheet.manage") && can("tasks.view", "command.pipeline.view");
  const q = useQuery({ queryKey: ["task-timer"], queryFn: () => api<TimerState>("/api/tasks/timer"), enabled, refetchInterval: 30_000, refetchOnWindowFocus: "always", staleTime: 5_000 }); // catches a task closed by someone else / in another tab
  const skew = useMemo(() => (q.data ? Date.parse(q.data.now) - Date.now() : 0), [q.data, q.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  return { enabled, state: q.data, loaded: q.isSuccess, skew };
}

export function useElapsed(startedAt: string | undefined, skew: number, pausedAt?: string | null) {
  const [, tick] = useState(0);
  useEffect(() => { if (!startedAt || pausedAt) return; const id = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(id); }, [startedAt, pausedAt]);
  return startedAt ? ((pausedAt ? Date.parse(pausedAt) : Date.now() + skew) - Date.parse(startedAt)) / 1000 : 0;
}

export function useTimerActions() {
  const qc = useQueryClient();
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["task-timer"] }); await qc.invalidateQueries({ queryKey: ["task-segments"] }); await qc.invalidateQueries({ queryKey: ["task-pending"] }); await qc.invalidateQueries({ queryKey: ["tasks"] }); };
  return {
    refresh,
    start: async (taskId: string): Promise<"ok" | "busy"> => {
      try { await api("/api/tasks/timer/start", { body: { taskId } }); await refresh(); await qc.invalidateQueries({ queryKey: ["task", taskId] }); await qc.invalidateQueries({ queryKey: ["tasks"] }); return "ok"; }
      catch (e) { if (e instanceof ApiError && e.code === "timer_running") return "busy"; throw e; }
    },
    /** null = the stretch was under 5 minutes and nothing was recorded (no prompt to show). */
    stop: async (): Promise<Stopped | null> => { const r = await api<Stopped | Discarded>("/api/tasks/timer/stop", { body: {} }); await refresh(); return "discarded" in r && r.discarded ? null : (r as Stopped); },
    pause: async () => { await api("/api/tasks/timer/pause", { body: {} }); await refresh(); },
    resume: async () => { await api("/api/tasks/timer/resume", { body: {} }); await refresh(); },
    cancel: async () => { await api("/api/tasks/timer/cancel", { body: {} }); await refresh(); },
  };
}

/** After the timer stops: a short description and the time become a billable time entry, or wait for later, or are dropped. */
export function LogTimeDialog({ seg, onClose }: { seg: Stopped; onClose: () => void }) {
  const l = useL();
  const { refresh } = useTimerActions();
  const [desc, setDesc] = useState(seg.title); // the entry already exists in the timesheet (draft); this only refines it
  const [minutes, setMinutes] = useState(String(Math.min(1440, seg.minutes)));
  const [billable, setBillable] = useState(Boolean(seg.clientId));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const codes = TIME_ERRORS;
  const save = async () => {
    setBusy(true); setError("");
    try {
      await api(`/api/tasks/segments/${seg.segmentId}/log`, { body: { description: desc.trim(), minutes: Number(minutes), billable: seg.clientId ? billable : false } });
      await refresh(); onClose();
    } catch (e) { const c = errCode(e); setError(codes[c] ? l(...codes[c]!) : sharedText(c, l)); } finally { setBusy(false); }
  };
  const valid = desc.trim().length > 0 && minutes.trim() !== "" && Number(minutes) >= 0 && Number(minutes) <= 1440;
  return (
    <Modal title={l("Temps enregistré", "Time recorded")} onClose={onClose}>
      <p className="mb-3 text-sm text-muted">{seg.title}{seg.clientName ? ` · ${seg.clientName}` : ""} · <b className="text-[var(--fg)]">{minLabel(seg.minutes)}</b></p>
      <p className="mb-3 text-xs text-muted">{l("Ce temps est déjà dans votre feuille de temps (brouillon). Vous pouvez préciser la description, la durée et la facturation.", "This time is already in your timesheet (draft). You can refine the description, duration and billing.")}</p>
      <label className="mb-3 block"><span className="label">{l("Qu'avez-vous fait ?", "What did you do?")}</span><textarea className="input min-h-[84px]" autoFocus value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={l("Brève description du travail", "Short description of the work")} maxLength={1000} /></label>
      <label className="mb-3 block"><span className="label">{l("Minutes", "Minutes")}</span><input className="input" type="number" min={0} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} /><span className="mt-1 block text-xs text-muted">{l("0 = ne pas enregistrer ce temps", "0 = do not record this time")}</span></label>
      <BillableChoice value={billable} onChange={setBillable} hasClient={Boolean(seg.clientId)} />
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2">
        <span />
        <div className="flex gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button><button className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}>{l("Enregistrer", "Save")}</button></div>
      </div>
    </Modal>
  );
}

/** Every stretch of time still waiting to be logged. */
function PendingDialog({ onClose }: { onClose: () => void }) {
  const l = useL();
  const [seg, setSeg] = useState<Stopped | null>(null);
  const q = useQuery({ queryKey: ["task-pending"], queryFn: () => api<Pending[]>("/api/tasks/segments/pending") });
  return (
    <Modal title={l("Temps à saisir", "Time to log")} onClose={onClose}>
      {!q.data?.length ? <p className="text-sm text-muted">{l("Rien à saisir.", "Nothing to log.")}</p> : (
        <ul className="space-y-2">{q.data.map((p) => (
          <li key={p.id} className="glass-flat flex items-center gap-3 p-3 text-sm"><div className="min-w-0 flex-1"><div className="truncate font-medium">{p.title}</div><div className="text-xs text-muted">{p.clientName ?? "—"} · {minLabel(p.minutes)}</div></div>
            <button className="btn btn-primary !py-1 text-xs" onClick={() => setSeg({ segmentId: p.id, taskId: p.taskId, minutes: p.minutes, title: p.title, clientId: p.clientId, clientName: p.clientName })}>{l("Saisir", "Log")}</button></li>))}</ul>)}
      <div className="mt-4 flex justify-end"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button></div>
      {seg && <LogTimeDialog seg={seg} onClose={() => setSeg(null)} />}
    </Modal>
  );
}

/** Always on screen while a timer runs, wherever you are in the app. */
export function TimerBar() {
  const l = useL();
  const nav = useNavigate();
  const { enabled, state, skew } = useTimerState();
  const { stop, pause, resume } = useTimerActions();
  const run = state?.running ?? null;
  const elapsed = useElapsed(run?.startedAt, skew, run?.pausedAt);
  const [log, setLog] = useState<Stopped | null>(null);
  const [list, setList] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(false);
  useEffect(() => { if (!notice) return; const id = setTimeout(() => setNotice(false), 5000); return () => clearTimeout(id); }, [notice]);
  if (!enabled || (!run && !state?.pendingCount && !log && !notice)) return null;
  const doStop = async () => { setError(""); try { const r = await stop(); setLog(r); setNotice(r === null); } catch (e) { setError(errMsg(e)); } };
  return (
    <>
      <div className="timer-bar fixed bottom-4 right-4 z-30 flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-3 rounded-2xl border border-white/15 p-3 shadow-2xl" style={{ background: "color-mix(in oklab, #0b0a14 82%, var(--brand))", backdropFilter: "blur(14px)" }} role="status">
        {run && (
          <>
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${run.pausedAt ? "" : "animate-pulse"}`} style={run.pausedAt ? { background: "var(--warn)" } : { background: "var(--ok)", boxShadow: "0 0 10px var(--ok)" }} />
            <button className="min-w-0 max-w-[220px] truncate text-left text-sm font-medium hover:underline" onClick={() => nav(`/tasks?open=${run.taskId}`)} title={l("Ouvrir la tâche", "Open the task")}>{run.title}</button>
            <span className="font-mono text-base tabular-nums">{clock(elapsed)}</span>
            <button className="btn !px-3 !py-1.5 text-xs" onClick={() => void (run.pausedAt ? resume() : pause()).catch((e) => setError(errMsg(e)))}>{run.pausedAt ? <Play size={12} /> : <Pause size={12} />}{run.pausedAt ? l("Reprendre", "Resume") : l("Pause", "Pause")}</button>
            <button className="btn btn-danger !px-3 !py-1.5 text-xs" onClick={() => void doStop()}><Square size={12} fill="currentColor" />{l("Arrêter", "Stop")}</button>
          </>
        )}
        {!!state?.pendingCount && (
          <button className="btn !py-1.5 text-xs" onClick={() => setList(true)}><Clock size={13} />{l("Temps à saisir", "Time to log")}: {minLabel(state.pendingMinutes)} ({state.pendingCount})</button>
        )}
        {notice && <span className="text-xs text-muted">{l(...SHORT_NOTICE)}</span>}
        {error && <span className="text-xs text-danger">{error}</span>}
      </div>
      {log && <LogTimeDialog seg={log} onClose={() => setLog(null)} />}
      {list && <PendingDialog onClose={() => setList(false)} />}
    </>
  );
}
