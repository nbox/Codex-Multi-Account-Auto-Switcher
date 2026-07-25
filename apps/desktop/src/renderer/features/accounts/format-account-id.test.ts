import { describe, expect, it } from "vitest";

import { formatCompactAccountId } from "./format-account-id.js";

describe("formatCompactAccountId", () => {
  it("keeps short IDs and compacts long stable IDs", () => {
    expect(formatCompactAccountId("short-id")).toBe("short-id");
    expect(formatCompactAccountId("11111111-1111-4111-8111-111111111111")).toBe(
      "11111111...111111",
    );
  });

  it("clamps custom head and tail lengths", () => {
    expect(formatCompactAccountId("abcdefghij", 0, 0)).toBe("a...j");
  });
});
