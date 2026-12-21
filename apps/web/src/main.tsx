import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./i18n";
import "./index.css";
import App from "./App";

// Browser validation bubbles ("Please fill out this field") follow the browser's language, not ours: say it in French, and what to do.
document.addEventListener("invalid", (e) => {
  const el = e.target as HTMLInputElement | null;
  if (!el?.validity || document.documentElement.lang === "en") return;
  const v = el.validity;
  el.setCustomValidity(v.valueMissing ? "Ce champ est obligatoire. Remplissez-le pour continuer."
    : v.typeMismatch ? (el.type === "email" ? "Entrez une adresse courriel valide, par exemple nom@exemple.com." : "Entrez une valeur valide.")
    : v.patternMismatch ? "Le format de ce champ n'est pas valide. Corrigez-le puis réessayez."
    : v.tooShort ? `Entrez au moins ${el.minLength} caractères.` : v.tooLong ? `Entrez au plus ${el.maxLength} caractères.`
    : v.rangeUnderflow ? `La valeur doit être d'au moins ${el.min}.` : v.rangeOverflow ? `La valeur doit être d'au plus ${el.max}.` : v.badInput ? "Entrez une valeur valide." : "Valeur invalide. Corrigez ce champ puis réessayez.");
}, true);
document.addEventListener("input", (e) => (e.target as HTMLInputElement | null)?.setCustomValidity?.(""), true);

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 10_000 } } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
