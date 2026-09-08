import { describe, expect, it } from "vitest";

import { classifyAccountPlan } from "./account-plan.js";

describe("account plan classification", () => {
  it.each(["plus", "pro", "business", "enterprise", "edu", "x10", "x20"])(
    "classifies %s as paid",
    (plan) => {
      expect(classifyAccountPlan(plan)).toBe("paid");
    },
  );

  it.each(["free", "free_workspace"])("classifies %s as free", (plan) => {
    expect(classifyAccountPlan(plan)).toBe("free");
  });

  it("fails closed for missing and future provider values", () => {
    expect(classifyAccountPlan(undefined)).toBe("unknown");
    expect(classifyAccountPlan("future_experimental_plan")).toBe("unknown");
  });
});
