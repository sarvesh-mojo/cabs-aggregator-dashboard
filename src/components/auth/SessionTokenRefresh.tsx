import { useEffect } from "react";
import {
  ensureFreshSession,
  REFRESH_POLL_MS,
} from "../../utils/sessionTokenRefresh";

/**
 * Keeps aggregator + viaVIP JWTs fresh while the user stays on a protected page.
 */
export default function SessionTokenRefresh() {
  useEffect(() => {
    let cancelled = false;

    const tick = () => {
      if (cancelled) return;
      if (document.visibilityState === "hidden") return;
      void ensureFreshSession();
    };

    tick();
    const id = window.setInterval(tick, REFRESH_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return null;
}
