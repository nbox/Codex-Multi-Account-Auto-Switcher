import { useEffect, useState } from "react";
import type { RouterRecoveryStatus } from "@codex-switcher/shared-ipc";

import { ActivityIndicator } from "./activity-indicator.js";
import { useAppLocalization } from "../localization.js";

const REASON_KEYS = {
  capacity: "renderer:app.recovery.reason.capacity",
  "rate-limit": "renderer:app.recovery.reason.rate-limit",
  server: "renderer:app.recovery.reason.server",
  transport: "renderer:app.recovery.reason.transport",
  unavailable: "renderer:app.recovery.reason.unavailable",
  unknown: "renderer:app.recovery.reason.unknown",
} as const satisfies Record<RouterRecoveryStatus["reason"], string>;

/** Reads the existing app status. It cannot submit, cancel, or replay a Codex request. */
export function RecoveryStatus() {
  const [recoveries, setRecoveries] = useState<readonly RouterRecoveryStatus[]>([]);
  const [now, setNow] = useState(Date.now);
  const { t } = useAppLocalization();
  useEffect(() => {
    let active = true;
    let reading = false;
    const refresh = async () => {
      if (reading || document.visibilityState === "hidden") return;
      reading = true;
      try {
        const status = await window.codexSwitcher.getAppStatus();
        if (active) {
          setRecoveries(status.recoveries ?? []);
          setNow(Date.now());
        }
      } catch {
        if (active) setRecoveries([]);
      } finally {
        reading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  if (recoveries.length === 0) return null;
  return (
    <section
      className="notice notice--warning recovery-status"
      aria-live="polite"
      aria-atomic="false"
      role="status"
    >
      <strong>
        <ActivityIndicator /> {t("renderer:app.recovery.title")}
      </strong>
      <ul>
        {recoveries.map((entry) => (
          <li key={entry.requestId}>
            <strong>
              {t("renderer:app.recovery.request", {
                id: entry.requestId.slice(0, 8),
                attempt: entry.attempt,
              })}
            </strong>
            <span>{t(REASON_KEYS[entry.reason])}</span>
            <span aria-live="off">
              {t("renderer:app.recovery.elapsed", {
                minutes: Math.floor(Math.max(0, now - entry.startedAt) / 60_000),
              })}
            </span>
            {entry.phase === "request" ? (
              <span>{t("renderer:app.recovery.requesting")}</span>
            ) : entry.phase === "response" ? (
              <span>{t("renderer:app.recovery.awaitingEvent")}</span>
            ) : entry.nextRetryAt === null ? null : (
              <span aria-live="off">
                {t("renderer:app.recovery.next", {
                  seconds: Math.max(0, Math.ceil((entry.nextRetryAt - now) / 1_000)),
                })}
              </span>
            )}
            {entry.deadlineAt === null ? null : (
              <span aria-live="off">
                {t("renderer:app.recovery.remaining", {
                  minutes: Math.max(0, Math.ceil((entry.deadlineAt - now) / 60_000)),
                })}
              </span>
            )}
          </li>
        ))}
      </ul>
      <p>{t("renderer:app.recovery.stop")}</p>
    </section>
  );
}
