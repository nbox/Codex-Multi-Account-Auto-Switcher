import { useEffect, useState } from "react";
import {
  ROUTER_RECOVERY_STATUS_LIMIT,
  type AppStatusResponse,
  type RouterRecoveryStatus,
  type RouterRecoveryStop,
} from "@codex-switcher/shared-ipc";

import { ActivityIndicator } from "./activity-indicator.js";
import { useAppLocalization } from "../localization.js";

const REASON_KEYS = {
  capacity: "renderer:app.recovery.reason.capacity",
  "rate-limit": "renderer:app.recovery.reason.rate-limit",
  quota: "renderer:app.recovery.reason.quota",
  overload: "renderer:app.recovery.reason.overload",
  server: "renderer:app.recovery.reason.server",
  transport: "renderer:app.recovery.reason.transport",
  unavailable: "renderer:app.recovery.reason.unavailable",
  unknown: "renderer:app.recovery.reason.unknown",
} as const satisfies Record<RouterRecoveryStatus["reason"], string>;

const STOP_KEYS = {
  attempts: "renderer:app.recovery.ended.attempts",
  deadline: "renderer:app.recovery.ended.deadline",
  "no-account": "renderer:app.recovery.ended.no-account",
  "bound-quota": "renderer:app.recovery.ended.bound-quota",
  "unsafe-replay": "renderer:app.recovery.ended.unsafe-replay",
  "sign-in": "renderer:app.recovery.ended.sign-in",
  busy: "renderer:app.recovery.ended.busy",
  other: "renderer:app.recovery.ended.other",
} as const satisfies Record<
  Exclude<RouterRecoveryStop["stopReason"], "cancelled" | "router-stopping">,
  string
>;

/** Reads the existing app status. It cannot submit, cancel, or replay a Codex request. */
export function RecoveryStatus() {
  const [status, setStatus] = useState<Pick<AppStatusResponse, "recoveries" | "lastRecoveryStop">>(
    {},
  );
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
          setStatus(status);
          setNow(Date.now());
        }
      } catch {
        if (active) setStatus({});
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
  const recoveries = status.recoveries ?? [];
  const first = recoveries[0];
  const stop = status.lastRecoveryStop;
  const ended =
    stop !== undefined && stop.stopReason !== "cancelled" && stop.stopReason !== "router-stopping"
      ? t(STOP_KEYS[stop.stopReason])
      : undefined;
  if (first === undefined && ended === undefined) return null;

  const requestDetails = (
    entry: Pick<RouterRecoveryStatus, "requestId" | "attempt"> & {
      maxAttempts?: number | null | undefined;
    },
  ) => (
    <>
      <strong>{t("renderer:app.recovery.request", { id: entry.requestId.slice(0, 8) })}</strong>
      {entry.attempt === 0 ? null : entry.maxAttempts == null ? (
        <span>{t("renderer:app.recovery.attempt", { attempt: entry.attempt })}</span>
      ) : (
        <span>
          {t("renderer:app.recovery.attemptOf", { attempt: entry.attempt, max: entry.maxAttempts })}
        </span>
      )}
    </>
  );
  return (
    <>
      {first === undefined ? null : (
        <section className="notice notice--warning recovery-status">
          <div className="recovery-status__summary" role="status">
            <strong>
              <ActivityIndicator /> {t("renderer:app.recovery.title")}
            </strong>
            <span>
              {t("renderer:app.recovery.count", {
                total:
                  recoveries.length === ROUTER_RECOVERY_STATUS_LIMIT
                    ? `${ROUTER_RECOVERY_STATUS_LIMIT}+`
                    : recoveries.length,
              })}
            </span>
            {recoveries.every((entry) => entry.reason === first.reason) ? (
              <span>{t(REASON_KEYS[first.reason])}</span>
            ) : null}
          </div>
          <details>
            <summary>{t("renderer:app.recovery.details")}</summary>
            <ul>
              {recoveries.map((entry) => {
                const seconds =
                  entry.nextRetryAt === null ? 0 : Math.ceil((entry.nextRetryAt - now) / 1_000);
                const phase =
                  entry.phase === "request"
                    ? t("renderer:app.recovery.requesting")
                    : entry.phase === "response"
                      ? t("renderer:app.recovery.awaitingEvent")
                      : seconds > 0
                        ? t("renderer:app.recovery.next", { seconds })
                        : t("renderer:app.recovery.waiting");
                return (
                  <li key={entry.requestId}>
                    <div className="recovery-status__row">
                      <strong>{phase}</strong>
                      <span>{t(REASON_KEYS[entry.reason])}</span>
                    </div>
                    <div className="recovery-status__row recovery-status__meta">
                      {requestDetails(entry)}
                      {(entry.accountSwitches ?? 0) > 0 ? (
                        <span>
                          {t("renderer:app.recovery.accountSwitches", {
                            switches: entry.accountSwitches,
                          })}
                        </span>
                      ) : null}
                      <span>
                        {t("renderer:app.recovery.elapsed", {
                          minutes: Math.floor(Math.max(0, now - entry.startedAt) / 60_000),
                        })}
                      </span>
                      {entry.deadlineAt === null || entry.deadlineAt <= now ? null : (
                        <span>
                          {t("renderer:app.recovery.remaining", {
                            minutes: Math.ceil((entry.deadlineAt - now) / 60_000),
                          })}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <p>{t("renderer:app.recovery.stop")}</p>
          </details>
        </section>
      )}
      {stop === undefined || ended === undefined ? null : (
        <section className="notice notice--warning recovery-status" key={stop.requestId}>
          <div className="recovery-status__summary" role="status">
            <strong>{t("renderer:app.recovery.stopped")}</strong>
            {stop.reason === "unknown" || stop.reason === "unavailable" ? null : (
              <span>{t(REASON_KEYS[stop.reason])}</span>
            )}
            <span>{ended}</span>
          </div>
          <details>
            <summary>{t("renderer:app.recovery.details")}</summary>
            <ul>
              <li className="recovery-status__row recovery-status__meta">{requestDetails(stop)}</li>
            </ul>
          </details>
        </section>
      )}
    </>
  );
}
