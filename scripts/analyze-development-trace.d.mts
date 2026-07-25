export interface DevelopmentTraceFinding {
  readonly severity: "fail" | "review";
  readonly code: string;
  readonly message: string;
}

export interface DevelopmentTraceReport {
  readonly status: "pass" | "review" | "fail";
  readonly actions: {
    readonly total: number;
    readonly errors: number;
  };
  readonly router: {
    readonly completed: number;
  };
  readonly renderer: {
    readonly commits: number;
  };
  readonly findings: readonly DevelopmentTraceFinding[];
}

export function analyzeDevelopmentTrace(
  entries: readonly Record<string, unknown>[],
  malformedLines?: number,
): DevelopmentTraceReport;
