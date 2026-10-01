import path from "node:path";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const workspaceRoot = path.resolve(import.meta.dirname, "..");

describe("ESLint source and artifact boundaries", () => {
  it("lints release sources and tests while excluding only generated artifacts", async () => {
    const eslint = new ESLint({ cwd: workspaceRoot });
    for (const source of [
      "tools/release/src/metadata.ts",
      "tools/release/src/metadata.test.ts",
      "tools/release/src/workflow-plan.ts",
      "packages/router/src/index.ts",
      "apps/desktop/src/main/index.ts",
    ]) {
      expect(await eslint.isPathIgnored(source), source).toBe(false);
    }
    for (const artifact of [
      "release/generated-artifact.js",
      "release/prepared/0.1.0/generated-plan.js",
      "tools/release/dist/generated.js",
      "apps/desktop/dist/main/generated.js",
    ]) {
      expect(await eslint.isPathIgnored(artifact), artifact).toBe(true);
    }
  });

  it("enforces the actual typed lint rules for release source files", async () => {
    const eslint = new ESLint({ cwd: workspaceRoot });
    const reports = await eslint.lintText("export const deliberateLintFailure: any = 1;\n", {
      filePath: "tools/release/src/metadata.ts",
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]?.errorCount).toBeGreaterThan(0);
    expect(reports[0]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: "@typescript-eslint/no-explicit-any", severity: 2 }),
      ]),
    );
    expect(reports[0]?.messages.some((message) => message.message.includes("File ignored"))).toBe(
      false,
    );
  }, 20_000);
});
