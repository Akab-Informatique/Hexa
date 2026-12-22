import { useTranslation } from "react-i18next";

/** Co-located bilingual strings: l("Clients", "Clients"). Returns the one for the current language. */
export function useL() {
  const { i18n } = useTranslation();
  const en = i18n.language === "en";
  return (fr: string, e: string) => (en ? e : fr);
}

export function useLocale() {
  const { i18n } = useTranslation();
  return i18n.language === "en" ? "en-CA" : "fr-CA";
}

// Building an Intl formatter is far costlier than using it: one per locale, reused by every table cell.
const moneyFormats = new Map<string, Intl.NumberFormat>();
export const money = (n: number | null | undefined, locale = "fr-CA") => {
  let f = moneyFormats.get(locale);
  if (!f) moneyFormats.set(locale, (f = new Intl.NumberFormat(locale, { style: "currency", currency: "CAD" })));
  return f.format(n ?? 0);
};

/** Dates travel as YYYY-MM-DD; format without any timezone shift. */
/** Display-only number and percentage in the reader's format (0,93 / 0.93 ; 9,975 % / 9.975%). */
export const decimal = (n: number, locale = "fr-CA", digits = 2) => n.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const percent = (n: number, locale = "fr-CA") => `${n.toLocaleString(locale, { maximumFractionDigits: 3 })}${locale.startsWith("fr") ? "\u00a0%" : "%"}`;
export const fmtDate = (s: string | null | undefined, locale = "fr-CA") =>
  s ? new Date(`${s.slice(0, 10)}T12:00:00`).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" }) : "—";

export const hours = (minutes: number) => `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;

export const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const mondayOf = (s: string) => {
  const d = new Date(`${s}T12:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
