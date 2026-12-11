import i18n from "i18next";
import { errorText, type Lang } from "@hexa/shared/errors";

/** The language of the interface (French unless the person chose English). */
export const currentLang = (): Lang => (i18n.language === "en" ? "en" : "fr");
/** The text of an error code from the shared dictionary, in the language of the `l(fr, en)` helper it is given. */
export const sharedText = (code: string, l: (fr: string, en: string) => string): string => errorText(code, l("fr", "en") === "en" ? "en" : "fr");

export class ApiError extends Error {
  /** The API's error code ("not_found", "validation", ...), or "" when the answer carried none. */
  readonly code: string;
  /** `message` is the French text for the person; use `code` to branch. */
  constructor(public status: number, public body: unknown) {
    const b = body && typeof body === "object" ? (body as { error?: unknown; message?: unknown }) : {};
    const code = typeof b.error === "string" ? b.error : "";
    super(typeof b.message === "string" && b.message ? b.message : code ? errorText(code) : errorText(status >= 500 ? "server_error" : "failed"));
    this.code = code;
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      credentials: "same-origin",
      headers: init.body !== undefined ? { "content-type": "application/json" } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, { error: "network" }); // offline, server down, request blocked: never show "Failed to fetch"
  }
  const text = await res.text().catch(() => "");
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); } catch { throw new ApiError(res.status, { error: res.status >= 500 ? "server_error" : "bad_response" }); } // an HTML error page from a proxy, for example
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}
