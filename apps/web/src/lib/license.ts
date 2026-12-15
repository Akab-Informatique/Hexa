import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

export type LicenseReason = "suspended" | "expired" | "unknown_key" | "unreachable" | "not_verified" | "invalid";

export interface License {
  usable: boolean;
  reason?: LicenseReason;
}

/** True when the instance runs in demo mode (DEMO_MODE=1): fictional data, nothing leaves the server. Same /api/config query. */
export function useDemoMode(): boolean {
  const q = useQuery({
    queryKey: ["config"],
    queryFn: () => api<{ branding: unknown; version: string; license?: License; demoMode?: boolean }>("/api/config"),
    staleTime: 5 * 60_000,
  });
  return q.data?.demoMode === true;
}

/** Reads the license state from /api/config (same query as useBranding, so no extra request). */
export function useLicense(): License {
  const q = useQuery({
    queryKey: ["config"],
    queryFn: () => api<{ branding: unknown; version: string; license?: License }>("/api/config"),
    staleTime: 5 * 60_000,
  });
  // Until the config arrives we assume usable, so the login screen never flashes the suspended notice.
  return q.data?.license ?? { usable: true };
}
