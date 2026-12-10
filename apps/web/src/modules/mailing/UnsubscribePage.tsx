import { useEffect, useState } from "react";
import { useBranding } from "../../lib/theme";

type State = { kind: "loading" } | { kind: "invalid" } | { kind: "ready"; firm: string; already: boolean } | { kind: "done"; firm: string } | { kind: "error" };

/** Public page opened from the unsubscribe link of a mass email (no sign-in). Always in French: the footer of the email is. */
export default function UnsubscribePage({ token }: { token: string }) {
  const brand = useBranding();
  const [s, setS] = useState<State>({ kind: "loading" });
  useEffect(() => {
    fetch(`/api/public/unsubscribe/${encodeURIComponent(token)}`).then(async (r) => {
      if (!r.ok) return setS({ kind: "invalid" });
      const j = (await r.json()) as { firm: string; already: boolean };
      setS({ kind: "ready", firm: j.firm, already: j.already });
    }).catch(() => setS({ kind: "error" }));
  }, [token]);
  const confirm = async () => {
    try {
      const r = await fetch(`/api/public/unsubscribe/${encodeURIComponent(token)}`, { method: "POST" });
      if (!r.ok) return setS({ kind: "invalid" });
      const j = (await r.json()) as { firm: string };
      setS({ kind: "done", firm: j.firm });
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
              <button className="btn btn-primary" onClick={() => void confirm()}>Me désabonner</button>
            </>)}
        {s.kind === "done" && <p role="status">Vous êtes désabonné. Vous ne recevrez plus les courriels d'information de {s.firm}. Vous continuerez de recevoir vos factures.</p>}
      </main>
    </div>
  );
}
