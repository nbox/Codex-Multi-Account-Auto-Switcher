import { describe, expect, it } from "vitest";

import { detectHomebrew } from "./homebrew-detection.js";

describe("Homebrew detection", () => {
  it("does not probe or expose Homebrew on non-macOS platforms", async () => {
    await expect(detectHomebrew("linux")).resolves.toBe(false);
    await expect(detectHomebrew("win32")).resolves.toBe(false);
  });
});
