import { store } from "../Redux/store";
import type { RootState } from "../Redux/store";
import { updateAuthTokens, logoutUser } from "../Redux/slices/authSlice";
import { aggregatorRefresh } from "../config/aggregator/api";

/** Refresh when fewer than this many ms remain on the JWT. */
export const REFRESH_SKEW_MS = 5 * 60 * 1000;

/** How often the background watcher checks expiry. */
export const REFRESH_POLL_MS = 60 * 1000;

let inflight: Promise<boolean> | null = null;

export function readJwtExpMs(token: string): number | null {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const payload = JSON.parse(json);
    return payload?.exp ? Number(payload.exp) * 1000 : null;
  } catch {
    return null;
  }
}

export function isAggregatorSession(state?: RootState): boolean {
  const s = state || (store.getState() as RootState);
  const partners = s.authStore?.login_partners || [];
  return partners.some(
    (p: string) => String(p || "").toLowerCase() === "aggregator"
  );
}

export function getSessionExpiryMs(state?: RootState): number | null {
  const s = state || (store.getState() as RootState);
  if (typeof s.authStore?.tokenExpiresAt === "number") {
    return s.authStore.tokenExpiresAt;
  }
  return readJwtExpMs(s.authStore?.login_JWT || "");
}

export function shouldRefreshSession(state?: RootState): boolean {
  const s = state || (store.getState() as RootState);
  if (!s.authStore?.is_login || !s.authStore?.login_JWT) return false;
  if (!isAggregatorSession(s)) return false;
  const exp = getSessionExpiryMs(s);
  if (!exp) return true; // unknown expiry → refresh proactively
  return Date.now() >= exp - REFRESH_SKEW_MS;
}

/**
 * Single-flight refresh of aggregator JWT + viaVIP analytics token.
 * Returns true when tokens were updated.
 */
export async function refreshSessionTokens(): Promise<boolean> {
  if (inflight) return inflight;

  inflight = (async () => {
    const state = store.getState() as RootState;
    if (!state.authStore?.is_login || !state.authStore?.login_JWT) {
      return false;
    }
    if (!isAggregatorSession(state)) return false;

    try {
      const next = await aggregatorRefresh(state.authStore.login_JWT);
      store.dispatch(
        updateAuthTokens({
          jwtToken: next.token,
          viaVipToken: next.viaVipToken || null,
          tokenExpiresAt:
            typeof next.expiresAt === "number" ? next.expiresAt : null,
        })
      );
      return true;
    } catch {
      return false;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

/** Refresh if near expiry. Used by the background watcher. */
export async function ensureFreshSession(): Promise<boolean> {
  if (!shouldRefreshSession()) return true;
  const ok = await refreshSessionTokens();
  if (!ok && shouldRefreshSession()) {
    // Refresh failed while expired (or past skew) — force re-login.
    const exp = getSessionExpiryMs();
    if (exp && Date.now() >= exp) {
      store.dispatch(logoutUser());
      if (typeof window !== "undefined" && !window.location.pathname.includes("/login")) {
        window.location.href = "/login";
      }
    }
    return false;
  }
  return ok;
}
