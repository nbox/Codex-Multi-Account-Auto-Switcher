import {
  Profiler,
  useCallback,
  useEffect,
  useRef,
  type ProfilerOnRenderCallback,
  type ReactNode,
} from "react";

import type { RendererTraceSample } from "@codex-switcher/shared-ipc";

interface MutableProfilerSample {
  readonly id: string;
  readonly phase: RendererTraceSample["phase"];
  commits: number;
  mounts: number;
  updates: number;
  totalActualDurationMs: number;
  maxActualDurationMs: number;
  totalBaseDurationMs: number;
}

const FLUSH_INTERVAL_MS = 15_000;

function roundedDuration(value: number): number {
  return Math.min(60_000, Math.round(Math.max(0, value) * 100) / 100);
}

export function DevelopmentProfiler({ children }: { readonly children: ReactNode }) {
  const samples = useRef(new Map<string, MutableProfilerSample>());

  const flush = useCallback(() => {
    if (samples.current.size === 0) return;
    const batch: RendererTraceSample[] = [...samples.current.values()].map((sample) => ({
      id: sample.id,
      phase: sample.phase,
      commits: Math.min(10_000, sample.commits),
      mounts: Math.min(10_000, sample.mounts),
      updates: Math.min(10_000, sample.updates),
      totalActualDurationMs: roundedDuration(sample.totalActualDurationMs),
      maxActualDurationMs: roundedDuration(sample.maxActualDurationMs),
      totalBaseDurationMs: roundedDuration(sample.totalBaseDurationMs),
    }));
    samples.current.clear();
    void window.codexSwitcher.recordRendererTrace(batch).catch(() => {
      // Development observability must never affect renderer behavior.
    });
  }, []);

  const onRender = useCallback<ProfilerOnRenderCallback>(
    (id, phase, actualDuration, baseDuration) => {
      const key = `${id}:${phase}`;
      const sample = samples.current.get(key) ?? {
        id,
        phase,
        commits: 0,
        mounts: 0,
        updates: 0,
        totalActualDurationMs: 0,
        maxActualDurationMs: 0,
        totalBaseDurationMs: 0,
      };
      sample.commits += 1;
      if (phase === "mount") sample.mounts += 1;
      else sample.updates += 1;
      sample.totalActualDurationMs += actualDuration;
      sample.maxActualDurationMs = Math.max(sample.maxActualDurationMs, actualDuration);
      sample.totalBaseDurationMs += baseDuration;
      samples.current.set(key, sample);
    },
    [],
  );

  useEffect(() => {
    const timer = window.setInterval(flush, FLUSH_INTERVAL_MS);
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", flushWhenHidden);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", flushWhenHidden);
    };
  }, [flush]);

  return (
    <Profiler id="app" onRender={onRender}>
      {children}
    </Profiler>
  );
}
