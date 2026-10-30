import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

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
    // ESLint is an external gate, not application code under test. Running its
    // TypeScript program outside V8's coverage worker avoids profiling the compiler.
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { ESLint } from "eslint";
const eslint = new ESLint({ cwd: process.cwd() });
const reports = await eslint.lintText("export const deliberateLintFailure: any = 1;\\n", {
  filePath: "tools/release/src/metadata.ts",
});
process.stdout.write(JSON.stringify(reports));`,
      ],
      {
        cwd: workspaceRoot,
        encoding: "utf8",
        // CI's immutable TypeScript program otherwise uses the on-disk file,
        // not the deliberate lintText buffer. Exercise CI without that shortcut.
        env: { ...process.env, CI: "true", TSESTREE_SINGLE_RUN: "false" },
        maxBuffer: 1024 * 1024,
        timeout: 30_000,
      },
    );
    const output: unknown = JSON.parse(stdout);
    expect(output).toEqual([
      expect.objectContaining({
        filePath: path.join(workspaceRoot, "tools/release/src/metadata.ts"),
        errorCount: expect.any(Number) as unknown,
        messages: expect.any(Array) as unknown,
      }),
    ]);
    const reports = output as ESLint.LintResult[];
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
  }, 35_000);
});
