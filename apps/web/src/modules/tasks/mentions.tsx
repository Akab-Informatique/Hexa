import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AtSign, X } from "lucide-react";
import { api } from "../../lib/api";
import { useL } from "../../lib/l";

export interface Colleague { id: string; name: string }
/** Colleagues who can be mentioned or tagged on a task (active staff who already see it). Staff-only endpoint. */
export const useMentionable = (taskId: string | null, enabled = true) =>
  useQuery({ queryKey: ["mentionable", taskId], enabled: Boolean(taskId) && enabled, staleTime: 60_000, queryFn: () => api<Colleague[]>(`/api/tasks/${taskId}/mentionable`) });

/** Small "@" button on a checklist point: pick a colleague to tag (they are notified and get the point in their to-do list), or remove the tag. */
export function TagPicker({ taskId, assignee, disabled, onPick }: { taskId: string; assignee: { id: string | null; name: string | null }; disabled?: boolean; onPick: (userId: string | null) => void }) {
  const l = useL();
  const [open, setOpen] = useState(false);
  const q = useMentionable(taskId, open);
  return (
    <span className="relative inline-flex items-center gap-1">
      {assignee.id && <span className="chip inline-flex items-center gap-1 text-xs">@{assignee.name}{!disabled && <button type="button" aria-label={l("Retirer le tag", "Remove tag")} onClick={() => onPick(null)}><X size={11} /></button>}</span>}
      {!disabled && <button type="button" className="p-1 text-muted hover:text-[var(--brand)]" aria-label={l("Taguer un collègue", "Tag a colleague")} aria-expanded={open} onClick={() => setOpen(!open)}><AtSign size={14} /></button>}
      {open && (
        <ul role="listbox" style={{ position: "absolute" }} className="glass absolute right-0 top-full z-30 mt-1 max-h-48 min-w-[180px] overflow-auto p-1 text-sm" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
          {!q.data?.length && <li className="px-2 py-1 text-muted">{l("Aucun collègue", "No colleague")}</li>}
          {q.data?.map((u) => <li key={u.id} role="option" aria-selected={u.id === assignee.id}><button type="button" className="w-full rounded px-2 py-1 text-left hover:bg-[var(--hover)]" onClick={() => { setOpen(false); onPick(u.id); }}>{u.name}</button></li>)}
        </ul>)}
    </span>
  );
}

/** Note text input with @ autocomplete (keyboard: arrows, Enter/Tab to pick, Esc to close). Mentioned ids are kept beside the text. */
export function MentionInput({ taskId, value, onChange, mentions, onMentions, placeholder, enabled }: { taskId: string; value: string; onChange: (v: string) => void; mentions: Colleague[]; onMentions: (m: Colleague[]) => void; placeholder: string; enabled: boolean }) {
  const l = useL();
  const q = useMentionable(taskId, enabled);
  const [idx, setIdx] = useState(0);
  const m = enabled ? /(?:^|\s)@([^\s@]*)$/.exec(value) : null;
  const list = m ? (q.data ?? []).filter((u) => u.name.toLowerCase().includes((m[1] ?? "").toLowerCase())).slice(0, 6) : [];
  const pick = (u: Colleague) => {
    onChange(value.replace(/@([^\s@]*)$/, `@${u.name} `));
    if (!mentions.some((x) => x.id === u.id)) onMentions([...mentions, u]);
    setIdx(0);
  };
  return (
    <span className="relative min-w-[200px] flex-1">
      <input className="input w-full" placeholder={placeholder} value={value} role="combobox" aria-expanded={list.length > 0} aria-autocomplete="list" aria-label={l("Note (@ pour mentionner)", "Note (@ to mention)")}
        onChange={(e) => { onChange(e.target.value); setIdx(0); }}
        onKeyDown={(e) => {
          if (!list.length) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setIdx((idx + 1) % list.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((idx + list.length - 1) % list.length); }
          else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick((list[idx] ?? list[0])!); }
          else if (e.key === "Escape") { e.preventDefault(); onChange(value.replace(/@([^\s@]*)$/, "$1")); }
        }} />
      {list.length > 0 && (
        <ul role="listbox" style={{ position: "absolute" }} className="glass absolute left-0 top-full z-30 mt-1 min-w-[200px] p-1 text-sm">
          {list.map((u, i) => <li key={u.id} role="option" aria-selected={i === idx}><button type="button" className="w-full rounded px-2 py-1 text-left" style={i === idx ? { background: "var(--hover)" } : undefined} onMouseDown={(e) => { e.preventDefault(); pick(u); }}>{u.name}</button></li>)}
        </ul>)}
    </span>
  );
}

/** Note body with the mentioned colleagues' "@Name" highlighted (matched by the names stored with the note's mention ids). */
export function NoteBody({ body, mentions }: { body: string; mentions: Colleague[] }): ReactNode {
  const names = mentions.map((m) => m.name).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!names.length) return body;
  const esc = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return body.split(new RegExp(`(@(?:${esc.join("|")}))`, "g")).map((part, i) => i % 2 ? <mark key={i} className="rounded px-1" style={{ background: "color-mix(in srgb, var(--brand) 22%, transparent)", color: "inherit" }}>{part}</mark> : part);
}
