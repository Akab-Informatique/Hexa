// Contract of the Excel time import (server and web). One import = one file, analysed, mapped by a person, previewed, then committed.
// Nothing is guessed silently: every name that is not an exact match is chosen by a person, and the server re-checks everything.

/** What the « Facturation » cell means. 'billed' = already invoiced outside the portal: never becomes work to bill. */
export type BillState = "unbilled" | "billed" | "unknown";
/** Why a row needs a person's decision before it can be imported (or why it cannot be). */
export type RowIssue =
  | "no_hours"          // blocking: cannot be imported, only skipped
  | "no_client" | "no_employee" | "bad_date" // blocking, same
  | "no_status"         // « Facturation » empty: the person says unbilled or billed
  | "hours_high"        // more than 12 h on one line
  | "duplicate_in_file" // same date, employee, client and hours as another row of the file
  | "duplicate_in_portal" // the portal already has an entry: same employee, date, client and minutes (known once names are mapped)
  | "already_imported"  // same row already brought in by an earlier import: always skipped
  | "tax_client_type";  // personal tax service on a business client

export interface ImportRow {
  row: number; // Excel row number, shown to the user
  date: string | null; employee: string; client: string; hours: number | null; service: string; comment: string; statusText: string; state: BillState;
  issues: RowIssue[];
}
/** 'exact': same name after ignoring case, accents, punctuation and legal suffixes, and only ONE candidate. 'saved': chosen by a person in an earlier import. */
export type MatchKind = "exact" | "saved" | "suggested" | "none";
export interface NameMatch { name: string; rows: number; hours: number; unbilledRows: number; unbilledHours: number; match: MatchKind; targetId: string | null; suggestions: { id: string; name: string; score: number }[] }
export interface ClientOption { id: string; name: string; clientType: "business" | "individual"; status: string }
export interface UserOption { id: string; name: string; active: boolean }

export interface ServiceMap { service: string; title: string; taskType: "standard" | "impot" }

export interface AnalyzeResult {
  sha256: string; fileName: string;
  rows: ImportRow[];
  ignoredRows: { row: number; reason: "empty" | "total"; text: string }[];
  /** Sum of all time rows, and the file's own total when it has one (null otherwise). */
  totalHours: number; fileTotalHours: number | null;
  clients: NameMatch[]; employees: NameMatch[]; services: (ServiceMap & { rows: number })[];
  clientOptions: ClientOption[]; userOptions: UserOption[];
  /** This exact file was already imported (batch still active). */
  previousImport: { id: string; at: string; by: string } | null;
}

/** Target of a client name: a client id, 'internal' (firm's own time: kept, not billable), 'skip', or 'per_row' (chosen row by row, e.g. « impôt »). */
export type ClientTarget = { kind: "client"; id: string } | { kind: "internal" } | { kind: "skip" } | { kind: "per_row" };
export interface ImportPlan {
  clients: Record<string, ClientTarget>; // by exact file name
  employees: Record<string, string>;     // file name -> user id
  services: ServiceMap[];
  rowClients: Record<string, ClientTarget>;                        // by row number; wins over `clients`
  rowDecisions: Record<string, "import" | "import_unbilled" | "import_billed" | "skip">; // by row number, for rows with issues
  /** Also keep the rows already invoiced, as non billable history. Off by default. */
  includeBilled: boolean;
}

export type Problem = { code: "client_unresolved" | "employee_unresolved" | "row_client_unresolved" | "row_decision_needed" | "service_unresolved" | "target_missing" | "day_over_24h"; name?: string; rows: number[] };
export interface ClientPreview {
  clientId: string | null; clientName: string; fileNames: string[];
  rows: number; excelHours: number; portalHours: number; // portalHours = what will be billed, 2 decimals per entry
  rates: { rate: number; source: string; hours: number }[]; amount: number; // before the 5 % and taxes
}
export interface PreviewResult {
  ready: boolean; problems: Problem[];
  /** Issues found once names are mapped (duplicates in the portal, tax client type), to be decided like the others. */
  rowIssues: { row: number; issues: RowIssue[]; detail?: string }[];
  toBill: { rows: number; excelHours: number; portalHours: number; amount: number; clients: ClientPreview[] };
  history: { rows: number; hours: number };   // already invoiced, kept as non billable
  internal: { rows: number; hours: number };
  /** reason: 'already_imported' | 'skipped' (person's decision) | 'client_skipped' | 'billed' | 'unresolved' | 'decision_needed' (the last two keep ready false). */
  skipped: { rows: number; hours: number; list: { row: number; reason: string }[] };
  /** rows and hours of the four groups add up to the file: false blocks the import. */
  balanced: boolean;
}
/** confirm.rows: every entry to create (toBill.rows + history.rows + internal.rows); confirm.portalHours: toBill.portalHours. */
export interface CommitRequest { fileName: string; fileB64: string; sha256: string; plan: ImportPlan; confirm: { rows: number; portalHours: number } }
export interface CommitResult { batchId: string; verified: true; entries: number; billingItems: number; hoursToBill: number }
export interface ImportBatch { id: string; fileName: string; at: string; by: string; entries: number; billedHours: number; undoneAt: string | null; canUndo: boolean; blocked: number }

const LEGAL = /\b(inc|ltee|ltd|limitee|limited|enr|senc|sencrl|corp|cie|co|llc)\b/g;
/** Name key for an exact match: no case, accents, punctuation or legal suffix. */
export const nameKey = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(LEGAL, " ").replace(/\s+/g, " ").trim();
/** Whole minutes for hours typed with decimals (0.167 -> 10, 0.083 -> 5). */
export const minutesOf = (hours: number): number => Math.round(hours * 60 + 1e-6);
