#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

function defaultLogPath() {
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "Codex Multi-Account Auto-Switcher",
      "logs",
      "application.jsonl",
    );
  }
  if (process.platform === "win32" && process.env["APPDATA"]) {
    return path.join(
      process.env["APPDATA"],
      "Codex Multi-Account Auto-Switcher",
      "logs",
      "application.jsonl",
    );
  }
  return path.resolve("application.jsonl");
}

function objectDetails(entry) {
  return entry?.details && typeof entry.details === "object" && !Array.isArray(entry.details)
    ? entry.details
    : {};
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseJsonLines(filePaths) {
  const entries = [];
  let malformedLines = 0;
  for (const filePath of filePaths) {
    const lines = readFileSync(filePath, "utf8").split(/\r?\n/u);
    for (const line of lines) {
      if (line.trim().length === 0) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry === "object") entries.push(entry);
        else malformedLines += 1;
      } catch {
        malformedLines += 1;
      }
    }
  }
  entries.sort((left, right) => String(left.timestamp).localeCompare(String(right.timestamp)));
  return { entries, malformedLines };
}

export function analyzeDevelopmentTrace(entries, malformedLines = 0) {
  const sessionStarts = entries.filter((entry) => entry.eventCode === "DEV_SESSION_STARTED");
  const latestStart = sessionStarts.at(-1);
  if (!latestStart) {
    return {
      status: "fail",
      session: null,
      actions: { total: 0, errors: 0, maxDurationMs: 0 },
      router: { total: 0, completed: 0, failed: 0, incomplete: 0, maxDurationMs: 0 },
      renderer: { summaries: 0, commits: 0, maxActualDurationMs: 0 },
      ipcReads: { calls: 0, errors: 0, busiestChannel: null },
      operationalErrors: [],
      compactedRepeats: 0,
      malformedLines,
      findings: [
        {
          severity: "fail",
          code: "missing-session",
          message: "No completed development trace session was found.",
        },
      ],
    };
  }

  const sessionDetails = objectDetails(latestStart);
  const sessionId =
    typeof sessionDetails.sessionId === "string" ? sessionDetails.sessionId : "unknown";
  const startedAt = String(latestStart.timestamp ?? "");
  const matchingEnd = entries.findLast(
    (entry) =>
      entry.eventCode === "DEV_SESSION_ENDED" &&
      objectDetails(entry).sessionId === sessionId &&
      String(entry.timestamp) >= startedAt,
  );
  const endedAt = matchingEnd ? String(matchingEnd.timestamp ?? "") : null;
  const sessionEntries = entries.filter((entry) => {
    const timestamp = String(entry.timestamp ?? "");
    return (
      timestamp >= startedAt &&
      (endedAt === null || timestamp <= endedAt) &&
      (String(entry.eventCode).startsWith("DEV_") ||
        objectDetails(entry).sessionId === sessionId ||
        entry.level === "error")
    );
  });

  const actions = sessionEntries.filter(
    (entry) => entry.eventCode === "DEV_IPC_ACTION" || entry.eventCode === "DEV_USER_ACTION",
  );
  const routerEntries = sessionEntries.filter((entry) => entry.eventCode === "DEV_ROUTER_REQUEST");
  const incomplete = sessionEntries.filter(
    (entry) => entry.eventCode === "DEV_ROUTER_REQUEST_INCOMPLETE",
  );
  const renderEntries = sessionEntries.filter((entry) => entry.eventCode === "DEV_RENDER_SUMMARY");
  const readSummaries = sessionEntries.filter(
    (entry) => entry.eventCode === "DEV_IPC_READ_SUMMARY",
  );

  const readChannels = new Map();
  for (const summary of readSummaries) {
    const channels = objectDetails(summary).channels;
    if (!Array.isArray(channels)) continue;
    for (const channel of channels) {
      if (!channel || typeof channel !== "object" || typeof channel.channel !== "string") continue;
      const aggregate = readChannels.get(channel.channel) ?? { calls: 0, errors: 0 };
      aggregate.calls += finiteNumber(channel.count);
      aggregate.errors += finiteNumber(channel.errorCount);
      readChannels.set(channel.channel, aggregate);
    }
  }
  const busiestChannel =
    [...readChannels.entries()].sort((left, right) => right[1].calls - left[1].calls)[0] ?? null;

  let commits = 0;
  let maxActualDurationMs = 0;
  for (const entry of renderEntries) {
    const samples = objectDetails(entry).samples;
    if (!Array.isArray(samples)) continue;
    for (const sample of samples) {
      if (!sample || typeof sample !== "object") continue;
      commits += finiteNumber(sample.commits);
      maxActualDurationMs = Math.max(maxActualDurationMs, finiteNumber(sample.maxActualDurationMs));
    }
  }

  const operationalErrors = sessionEntries
    .filter((entry) => entry.level === "error")
    .map((entry) => String(entry.eventCode));
  const failedActions = actions.filter((entry) => objectDetails(entry).outcome === "error").length;
  const failedRouterRequests = routerEntries.filter(
    (entry) => objectDetails(entry).outcome !== "request-completed",
  ).length;
  const durationMs =
    endedAt === null ? null : Math.max(0, Date.parse(endedAt) - Date.parse(startedAt));
  const readCalls = [...readChannels.values()].reduce((sum, value) => sum + value.calls, 0);
  const readErrors = [...readChannels.values()].reduce((sum, value) => sum + value.errors, 0);
  const minutes = durationMs === null ? null : Math.max(durationMs / 60_000, 1 / 60);
  const busiestRate =
    busiestChannel === null || minutes === null ? 0 : busiestChannel[1].calls / minutes;

  const findings = [];
  if (endedAt === null) {
    findings.push({
      severity: "fail",
      code: "session-not-closed",
      message: "Quit the application from the tray before evaluating release readiness.",
    });
  }
  if (malformedLines > 0) {
    findings.push({
      severity: "fail",
      code: "malformed-log-lines",
      message: `${malformedLines} JSONL line(s) could not be parsed.`,
    });
  }
  if (failedActions > 0) {
    findings.push({
      severity: "fail",
      code: "failed-actions",
      message: `${failedActions} renderer action(s) ended with an error.`,
    });
  }
  if (incomplete.length > 0) {
    findings.push({
      severity: "fail",
      code: "incomplete-router-requests",
      message: `${incomplete.length} router request(s) lacked a terminal event.`,
    });
  }
  if (operationalErrors.length > 0) {
    findings.push({
      severity: "fail",
      code: "operational-errors",
      message: `Operational errors were recorded: ${[...new Set(operationalErrors)].join(", ")}.`,
    });
  }
  if (failedRouterRequests > 0) {
    findings.push({
      severity: "review",
      code: "failed-router-requests",
      message: `${failedRouterRequests} router request(s) failed or were interrupted; confirm they belong to an intentional recovery scenario.`,
    });
  }
  if (actions.length === 0) {
    findings.push({
      severity: "review",
      code: "no-actions",
      message: "No semantic renderer action was exercised.",
    });
  }
  if (routerEntries.length === 0) {
    findings.push({
      severity: "review",
      code: "no-router-requests",
      message: "No end-to-end Codex router request was exercised.",
    });
  }
  if (renderEntries.length === 0) {
    findings.push({
      severity: "review",
      code: "no-render-profile",
      message: "No React profiler interval was captured.",
    });
  }
  if (readErrors > 0) {
    findings.push({
      severity: "review",
      code: "read-errors",
      message: `${readErrors} read-only IPC call(s) failed.`,
    });
  }
  if (busiestRate > 30) {
    findings.push({
      severity: "review",
      code: "high-read-rate",
      message: `${busiestChannel[0]} averaged ${busiestRate.toFixed(1)} calls/minute.`,
    });
  }
  if (maxActualDurationMs > 50) {
    findings.push({
      severity: maxActualDurationMs > 200 ? "fail" : "review",
      code: "slow-render",
      message: `Maximum development render duration was ${maxActualDurationMs.toFixed(2)} ms.`,
    });
  }

  const status = findings.some((finding) => finding.severity === "fail")
    ? "fail"
    : findings.some((finding) => finding.severity === "review")
      ? "review"
      : "pass";
  return {
    status,
    session: {
      id: sessionId,
      startedAt,
      endedAt,
      durationMs,
      appVersion: sessionDetails.appVersion ?? null,
      platform: sessionDetails.platform ?? null,
      architecture: sessionDetails.architecture ?? null,
      locale: sessionDetails.locale ?? null,
      compatibilityMode: sessionDetails.compatibilityMode ?? null,
    },
    actions: {
      total: actions.length,
      errors: failedActions,
      maxDurationMs: Math.max(
        0,
        ...actions.map((entry) => finiteNumber(objectDetails(entry).durationMs)),
      ),
    },
    router: {
      total: routerEntries.length,
      completed: routerEntries.length - failedRouterRequests,
      failed: failedRouterRequests,
      incomplete: incomplete.length,
      maxDurationMs: Math.max(
        0,
        ...routerEntries.map((entry) => finiteNumber(objectDetails(entry).durationMs)),
      ),
    },
    renderer: { summaries: renderEntries.length, commits, maxActualDurationMs },
    ipcReads: {
      calls: readCalls,
      errors: readErrors,
      busiestChannel:
        busiestChannel === null
          ? null
          : { channel: busiestChannel[0], calls: busiestChannel[1].calls },
    },
    operationalErrors,
    compactedRepeats: entries
      .filter(
        (entry) =>
          entry.eventCode === "LOG_REPEAT_SUMMARY" &&
          String(entry.timestamp ?? "") >= startedAt &&
          (endedAt === null || String(entry.timestamp ?? "") <= endedAt),
      )
      .reduce((sum, entry) => sum + finiteNumber(objectDetails(entry).repeatCount), 0),
    malformedLines,
    findings,
  };
}

function printHumanReport(report, files) {
  const lines = [
    "Development trace report",
    `Status: ${report.status.toUpperCase()}`,
    `Source: ${files.join(", ")}`,
  ];
  if (report.session) {
    lines.push(
      `Session: ${report.session.id}`,
      `Started: ${report.session.startedAt}`,
      `Ended: ${report.session.endedAt ?? "not recorded"}`,
      `Runtime: ${report.session.appVersion ?? "unknown"} / ${report.session.platform ?? "unknown"} / ${report.session.architecture ?? "unknown"}`,
    );
  }
  lines.push(
    `Actions: ${report.actions.total}, errors ${report.actions.errors}, max ${report.actions.maxDurationMs.toFixed(2)} ms`,
    `Router: ${report.router.total}, completed ${report.router.completed}, failed ${report.router.failed}, incomplete ${report.router.incomplete}`,
    `Renderer: ${report.renderer.commits} commits, max ${report.renderer.maxActualDurationMs.toFixed(2)} ms (React StrictMode development measurements)`,
    `Read IPC: ${report.ipcReads.calls} calls, ${report.ipcReads.errors} errors`,
    `Compacted repeat occurrences: ${report.compactedRepeats}`,
    "Findings:",
  );
  if (report.findings.length === 0) lines.push("- PASS: no trace finding");
  else {
    for (const finding of report.findings) {
      lines.push(`- ${finding.severity.toUpperCase()} ${finding.code}: ${finding.message}`);
    }
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

function main() {
  const json = process.argv.includes("--json");
  const files = process.argv
    .slice(2)
    .filter((argument) => argument !== "--json" && argument !== "--")
    .map((argument) => path.resolve(argument));
  if (files.length === 0) files.push(defaultLogPath());
  const missing = files.filter((filePath) => !existsSync(filePath));
  if (missing.length > 0) {
    process.stderr.write(`Development trace file not found: ${missing.join(", ")}\n`);
    process.exitCode = 1;
    return;
  }
  const { entries, malformedLines } = parseJsonLines(files);
  const report = analyzeDevelopmentTrace(entries, malformedLines);
  if (json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else printHumanReport(report, files);
  if (report.status === "fail") process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main();
}
