import { useEffect, useState } from "react";
import { Chip } from "./kit";
import { previewKind } from "./FilePreview";
import { useL, useLocale } from "../lib/l";
import { actionLabel, fmtStamp, roleLabel, statusLabel, statusTone } from "../lib/bills";

export const StatusChip = ({ status }: { status: string }) => { const l = useL(); return <Chip tone={statusTone(status)}>{statusLabel(status, l)}</Chip>; };

export interface BillFile { id: string; name: string; mime: string; size: number; sha256?: string; createdAt: string }

/** An attachment shown right on the page (PDF in the browser's viewer, picture as a picture). The bytes come from `base/<id>`. */
export function InlinePreview({ files, base, onOpen }: { files: BillFile[]; base: string; onOpen?: (f: BillFile) => void }) {
  const l = useL();
  const [sel, setSel] = useState(0);
  const f = files[Math.min(sel, files.length - 1)];
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    if (!f) return;
    let alive = true; let made: string | null = null;
    setUrl(null); setErr(false);
    fetch(`${base}/${f.id}`, { credentials: "same-origin" }).then(async (r) => {
      if (!r.ok) throw new Error();
      const buf = await r.arrayBuffer();
      if (!alive) return;
      made = URL.createObjectURL(new Blob([buf], { type: f.mime }));
      setUrl(made);
    }).catch(() => alive && setErr(true));
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [f?.id, base]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!f) return null;
  const kind = previewKind(f.name);
  return (
    <div className="glass flex min-w-0 flex-col p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {files.map((x, i) => <button key={x.id} type="button" className={`btn !py-1 text-xs max-w-full ${i === sel ? "btn-primary" : ""}`} onClick={() => setSel(i)}><span className="truncate">{x.name}</span></button>)}
        {onOpen && <button type="button" className="btn !py-1 text-xs ml-auto" onClick={() => onOpen(f)}>{l("Plein écran", "Full screen")}</button>}
      </div>
      <div className="h-[55vh] min-h-[260px] overflow-auto rounded-xl bg-white lg:h-[72vh]">
        {err ? <p role="alert" className="p-4 text-sm text-danger">{l("Impossible de charger le fichier.", "Could not load the file.")}</p>
          : !url ? <p className="p-4 text-sm text-muted">…</p>
          : kind === "pdf" ? <iframe title={f.name} src={url} className="h-full w-full border-0" />
          : <img src={url} alt={f.name} className="mx-auto max-w-full" />}
      </div>
    </div>
  );
}

export interface TimelineEvent { id: number | string; action: string; userName: string; role: string; at: string; comment?: string | null }
export function Timeline({ events }: { events: TimelineEvent[] }) {
  const l = useL();
  const loc = useLocale();
  if (!events.length) return null;
  return (
    <section className="glass p-4">
      <h2 className="mb-3 font-semibold">{l("Historique", "History")}</h2>
      <ol className="space-y-3 border-l border-white/15 pl-4">
        {events.map((e) => (
          <li key={e.id} className="relative text-sm">
            <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full" style={{ background: "var(--brand)" }} />
            <div className="flex flex-wrap items-baseline gap-x-2"><span className="font-medium">{actionLabel(e.action, l)}</span><span className="text-xs text-muted">{e.userName} · {roleLabel(e.role, l)} · {fmtStamp(e.at, loc)}</span></div>
            {e.comment && <p className="mt-0.5 whitespace-pre-wrap break-words text-muted">{e.comment}</p>}
          </li>))}
      </ol>
    </section>
  );
}

export const fileSize = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} Mo` : `${Math.max(1, Math.round(n / 1024))} Ko`);
