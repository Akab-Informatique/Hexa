import { useEffect, useRef, useState } from "react";
import { Download, Printer, X } from "lucide-react";
import { useL } from "../lib/l";

type Kind = "pdf" | "image" | "html" | "text" | "other";
const ext = (name: string) => name.toLowerCase().split(".").pop() ?? "";
export function previewKind(name: string): Kind {
  const e = ext(name);
  if (e === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"].includes(e)) return "image";
  if (["html", "htm"].includes(e)) return "html";
  if (["txt", "log", "csv", "json", "md", "xml", "ini", "eml", "yml", "yaml"].includes(e)) return "text";
  return "other";
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const IMG_TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml" };

/**
 * A file shown in a window over the page, with Download and Print. The bytes come from `url` (a download endpoint of this app);
 * nothing from the file runs: pictures are shown as pictures, text and e-mail pages in a frame that blocks scripts, PDFs by the browser's viewer.
 */
export default function FilePreview({ name, url, onClose }: { name: string; url: string; onClose: () => void }) {
  const l = useL();
  const kind = previewKind(name);
  const frame = useRef<HTMLIFrameElement>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [doc, setDoc] = useState<string | null>(null); // srcdoc for html / text / image
  const [error, setError] = useState("");

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  useEffect(() => {
    let alive = true; let made: string | null = null;
    (async () => {
      try {
        const res = await fetch(url, { credentials: "same-origin" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (!alive) return;
        const e = ext(name);
        const typed = (type: string) => new Blob([buf], { type });
        if (kind === "pdf") made = URL.createObjectURL(typed("application/pdf"));
        else if (kind === "image") { made = URL.createObjectURL(typed(IMG_TYPE[e] ?? "image/png")); setDoc(`<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff"><img src="${made}" style="max-width:100%;height:auto"></body>`); }
        else if (kind === "html") {
          // No script is allowed by the frame's sandbox; this also stops a file from loading pictures or styles from other sites (tracking pixels).
          const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'">${new TextDecoder().decode(buf)}`;
          // The e-mail page Hexa makes is always dark text on white, whatever the theme of the app or of a browser extension.
          setDoc(name.startsWith("Courriel - ") ? `<meta name="color-scheme" content="light"><meta name="darkreader-lock"><style>:root{color-scheme:light!important}html,body{background:#fff!important}body,h1,td,pre{color:#1a1a1f!important}td:first-child{color:#666!important}</style>${html}` : html);
        }
        else if (kind === "text") setDoc(`<body style="margin:20px;font:14px/1.55 ui-monospace,Consolas,monospace;color:#1a1a1f"><pre style="white-space:pre-wrap;word-wrap:break-word;margin:0">${esc(new TextDecoder().decode(buf))}</pre></body>`);
        made = made ?? URL.createObjectURL(typed("application/octet-stream"));
        setBlobUrl(made);
      } catch { if (alive) setError(l("Impossible de charger le fichier.", "Could not load the file.")); }
    })();
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [url, name, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const print = () => {
    try { frame.current?.contentWindow?.focus(); frame.current?.contentWindow?.print(); }
    catch { if (blobUrl) window.open(blobUrl, "_blank", "noopener"); }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: "rgb(0 0 0 / 0.65)", backdropFilter: "blur(4px)" }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="glass solid flex h-[90vh] w-full max-w-5xl flex-col p-4" role="dialog" aria-modal="true" aria-label={name}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold" title={name}>{name}</h2>
          {blobUrl && <a className="btn no-underline" href={blobUrl} download={name}><Download size={15} />{l("Télécharger", "Download")}</a>}
          {blobUrl && kind !== "other" && <button className="btn" onClick={print}><Printer size={15} />{l("Imprimer", "Print")}</button>}
          <button className="btn !p-1.5" onClick={onClose} aria-label={l("Fermer", "Close")}><X size={16} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden rounded-xl bg-white">
          {error ? <p role="alert" className="p-6 text-sm text-danger">{error}</p>
            : !blobUrl ? <p className="p-6 text-sm text-muted">…</p>
            : kind === "pdf" ? <iframe ref={frame} title={name} src={blobUrl} className="h-full w-full border-0" />
            : doc !== null ? <iframe ref={frame} title={name} srcDoc={doc} sandbox="allow-same-origin allow-modals" className="h-full w-full border-0 bg-white" />
            : <div className="grid h-full place-items-center p-6 text-center text-sm text-neutral-700">{l("Pas d'aperçu pour ce type de fichier. Utilisez Télécharger pour l'ouvrir.", "No preview for this kind of file. Use Download to open it.")}</div>}
        </div>
      </div>
    </div>
  );
}
