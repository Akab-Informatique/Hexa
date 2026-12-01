import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell } from "lucide-react";
import { isAppPath, relTime, useNotifications, type Notif } from "../lib/notifications";
import { useL, useLocale } from "../lib/l";

/** Bell with an unread badge and a panel of the person's notifications (generic: each has a title, body and in-app link). */
export function NotificationBell({ up = false }: { up?: boolean }) {
  const l = useL(); const loc = useLocale(); const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { q, readOne, readAll } = useNotifications();
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const n = q.data?.unreadCount ?? 0;
  const go = (x: Notif) => {
    if (!x.readAt) readOne.mutate(x.id);
    setOpen(false);
    if (isAppPath(x.link)) nav(x.link);
  };
  return (
    <div className="relative" ref={box}>
      <button className="btn relative !p-2" onClick={() => setOpen((o) => !o)} aria-label={l("Notifications", "Notifications")} aria-expanded={open} title={l("Notifications", "Notifications")}>
        <Bell size={15} />
        {n > 0 && <span className="absolute -right-1 -top-1 grid min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[10px] font-semibold leading-4 text-white">{n > 99 ? "99+" : n}</span>}
      </button>
      {open && (
        <div className={`glass solid absolute z-50 w-80 max-w-[85vw] p-2 ${up ? "bottom-full left-0 mb-2" : "left-0 top-full mt-2"}`} role="dialog" aria-label="Notifications">
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-sm font-semibold">Notifications</span>
            <button className="text-xs underline disabled:opacity-40" disabled={!n} onClick={() => readAll.mutate()}>{l("Tout marquer comme lu", "Mark all as read")}</button>
          </div>
          <ul className="max-h-96 overflow-auto">
            {!q.data?.items.length && <li className="px-2 py-4 text-sm text-muted">{l("Aucune notification.", "No notifications.")}</li>}
            {q.data?.items.map((x) => (
              <li key={x.id}>
                <button className="block w-full rounded px-2 py-2 text-left hover:bg-white/10" onClick={() => go(x)}>
                  <div className={`text-sm ${x.readAt ? "" : "font-semibold"}`}>{x.title}</div>
                  {x.body && <div className="text-xs text-muted">{x.body}</div>}
                  <div className="text-[11px] text-muted">{relTime(x.createdAt, loc)}</div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
