import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { useL, useLocale } from "../lib/l";
import { isAppPath, markPopupSeen, popupSeen, relTime, useNotifications, type Notif } from "../lib/notifications";
import { Modal } from "./ui";

/** After sign-in (and once per browser session on an existing session): lists unread notifications. */
export function NotificationPopup() {
  const { me } = useAuth(); const l = useL(); const loc = useLocale(); const nav = useNavigate();
  const { q, readOne, readAll } = useNotifications();
  const uid = me.user?.id;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Notif[]>([]);
  useEffect(() => {
    if (!uid || !q.data || popupSeen(uid)) return;
    markPopupSeen(uid);
    const unread = q.data.items.filter((x) => !x.readAt);
    if (unread.length) { setItems(unread); setOpen(true); }
  }, [uid, q.data]);
  if (!open) return null;
  const close = () => setOpen(false);
  const go = (x: Notif) => {
    readOne.mutate(x.id); close();
    if (isAppPath(x.link)) nav(x.link);
  };
  const n = Math.max(q.data?.unreadCount ?? 0, items.length);
  return (
    <Modal title={l(`Vos notifications (${n} non lue${n > 1 ? "s" : ""})`, `Your notifications (${n} unread)`)} onClose={close}>
      <ul className="max-h-[50vh] overflow-auto">
        {items.map((x) => (
          <li key={x.id}>
            <button className="block w-full rounded px-2 py-2 text-left hover:bg-white/10" onClick={() => go(x)}>
              <div className="text-sm font-semibold">{x.title}</div>
              {x.body && <div className="text-xs text-muted">{x.body}</div>}
              <div className="text-[11px] text-muted">{relTime(x.createdAt, loc)}</div>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn" onClick={() => { readAll.mutate(); close(); }}>{l("Tout marquer comme lu", "Mark all as read")}</button>
        <button className="btn" onClick={close}>{l("Fermer", "Close")}</button>
      </div>
    </Modal>
  );
}
