export type AccountPlanClass = "free" | "paid" | "unknown";

const FREE_PLANS = new Set(["free", "free_workspace"]);
const PAID_PLANS = new Set([
  "plus",
  "pro",
  "prolite",
  "team",
  "business",
  "enterprise",
  "edu",
  "education",
  "edu_plus",
  "edu_pro",
  "k12",
  "go",
  "hc",
  "finserv",
  "quorum",
  "sci",
  "self_serve_business_usage_based",
  "enterprise_cbp_usage_based",
  "enterprise_cbp_automation",
  "x10",
  "x20",
]);

/** Classifies only known provider values; future/ambiguous values fail closed as unknown. */
export function classifyAccountPlan(plan: string | undefined): AccountPlanClass {
  const normalized = plan?.trim().toLowerCase();
  if (normalized === undefined || normalized.length === 0) return "unknown";
  if (FREE_PLANS.has(normalized)) return "free";
  if (PAID_PLANS.has(normalized)) return "paid";
  return "unknown";
}
