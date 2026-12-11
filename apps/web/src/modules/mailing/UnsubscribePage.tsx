import { useEffect, useState } from "react";
import { useBranding } from "../../lib/theme";

type State = { kind: "loading" } | { kind: "invalid" } | { kind: "ready"; firm: string; already: boolean; shared: number } | { kind: "done"; firm: string; scope: "client" | "address" } | { kind: "error" };

/** Public page opened from the unsubscribe link of a mass email (no sign-in). Always in French: the footer of the email is. */
export default function UnsubscribePage({ token }: { token: string }) {
  const brand = useBranding();
  const [s, setS] = useState<State>({ kind: "loading" });
  useEffect(() => {
    fetch(`/api/public/unsubscribe/${encodeURIComponent(token)}`).then(async (r) => {
      if (!r.ok) return setS({ kind: "invalid" });
      const j = (await r.json()) as { firm: string; already: boolean; sharedCount?: number };
      setS({ kind: "ready", firm: j.firm, already: j.already, shared: j.sharedCount ?? 0 });
    }).catch(() => setS({ kind: "error" }));
  }, [token]);
  const confirm = async (scope: "client" | "address") => {
    try {
      const r = await fetch(`/api/public/unsubscribe/${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope }) });
      if (!r.ok) return setS({ kind: "invalid" });
      const j = (await r.json()) as { firm: string };
      setS({ kind: "done", firm: j.firm, scope });
    } catch { setS({ kind: "error" }); }
  };
  return (
    <div className="relative flex min-h-full items-center justify-center p-4">
      <div className="canvas" />
      <main className="glass solid relative z-10 w-full max-w-md p-8 text-center">
        <h1 className="mb-3 text-xl font-semibold">{brand.appName}</h1>
        {s.kind === "loading" && <p className="text-sm text-muted" role="status">…</p>}
        {s.kind === "invalid" && <p role="alert">Ce lien de désabonnement n'est pas valide.</p>}
        {s.kind === "error" && <p role="alert">Une erreur est survenue. Réessayez plus tard.</p>}
        {s.kind === "ready" && (s.already
          ? <p>Vous êtes déjà désabonné des courriels d'information de {s.firm}. Vous continuerez de recevoir vos factures.</p>
          : <>
              <p className="mb-5">Voulez-vous ne plus recevoir les courriels d'information de {s.firm} ? Vous continuerez de recevoir vos factures.</p>
              {s.shared > 0 && <p className="mb-4 text-sm text-muted">Cette adresse courriel est aussi utilisée pour {s.shared === 1 ? "un autre dossier client" : `${s.shared} autres dossiers clients`} de {s.firm}. Vous pouvez vous désabonner seulement pour ce dossier, ou pour tous les dossiers qui utilisent cette adresse.</p>}
              <div className="flex flex-col gap-2">
                <button className="btn btn-primary" onClick={() => void confirm("client")}>{s.shared > 0 ? "Me désabonner (ce dossier seulement)" : "Me désabonner"}</button>
                {s.shared > 0 && <button className="btn" onClick={() => void confirm("address")}>Me désabonner (tous les dossiers de cette adresse)</button>}
              </div>
            </>)}
        {s.kind === "done" && <p role="status">Vous êtes désabonné{s.scope === "address" ? " pour tous les dossiers qui utilisent cette adresse" : ""}. Vous ne recevrez plus les courriels d'information de {s.firm}{s.scope === "client" ? " pour ce dossier" : ""}. Vous continuerez de recevoir vos factures.</p>}
      </main>
    </div>
  );
}
