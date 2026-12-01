import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export interface Notif { id: string; kind: string; title: string; body: string; link: string; createdAt: string; readAt: string | null }
export interface NotifData { items: Notif[]; unreadCount: number }

/** Shared by the bell and the sign-in popup so counts stay in sync. */
export function useNotifications() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["notifications"], queryFn: () => api<NotifData>("/api/notifications"),
    refetchInterval: 60_000, refetchIntervalInBackground: false, staleTime: 30_000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["notifications"] });
  const readOne = useMutation({ mutationFn: (id: string) => api(`/api/notifications/${id}/read`, { method: "POST" }), onSuccess: refresh });
  const readAll = useMutation({ mutationFn: () => api("/api/notifications/read-all", { method: "POST" }), onSuccess: refresh });
  return { q, readOne, readAll };
}

export const relTime = (iso: string, loc: string) => {
  const m = Math.round((new Date(iso).getTime() - Date.now()) / 60_000);
  const f = new Intl.RelativeTimeFormat(loc, { numeric: "auto" });
  if (Math.abs(m) < 60) return f.format(m, "minute");
  if (Math.abs(m) < 1440) return f.format(Math.round(m / 60), "hour");
  return f.format(Math.round(m / 1440), "day");
};

export const isAppPath = (p: string) => p.startsWith("/") && !p.startsWith("//");

/** One popup per browser session and user; cleared on logout so the next sign-in shows it again. */
export const POPUP_KEY = "hexa.notif.popup";
export const popupSeen = (uid: string) => { try { return sessionStorage.getItem(POPUP_KEY) === uid; } catch { return true; } };
export const markPopupSeen = (uid: string) => { try { sessionStorage.setItem(POPUP_KEY, uid); } catch { /* ignore */ } };
export const clearPopupSeen = () => { try { sessionStorage.removeItem(POPUP_KEY); } catch { /* ignore */ } };
