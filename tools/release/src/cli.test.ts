import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

describe("release planner CLI", () => {
  it("uses the explicit publication gate before creating and publishing a draft", async () => {
    const workflow = await readFile(
      path.resolve(import.meta.dirname, "../../../.github/workflows/release.yml"),
      "utf8",
    );
    expect(workflow).toContain("publication gate");
    expect(workflow).toContain("run: corepack pnpm build:release-tools");
    expect(workflow).toContain("cancel-in-progress: false");
    expect(workflow).toContain("github.event.before");
    expect(workflow).toContain("should_build");
    expect(workflow).toContain("No desktop version change");
    expect(workflow).toContain("needs.plan.outputs.should_build == 'true'");
    expect(workflow).toContain("actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a");
    expect(workflow).toContain(
      "actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c",
    );
    expect(workflow).toContain("CSC_IDENTITY_AUTO_DISCOVERY");
    expect(workflow).toContain("Package ad-hoc-signed macOS DMGs");
    expect(workflow).toContain("Signature=adhoc");
    expect(workflow).toContain("codesign --verify --deep --strict");
    expect(workflow).toContain("Smoke-test packaged macOS application");
    expect(workflow).toContain("Smoke-test packaged Windows application");
    expect(workflow).toContain("PACKAGED_APP_PATH");
    expect(workflow).toContain("stage-assets");
    expect(workflow).toContain("prepare-release");
    expect(workflow).not.toContain("linux");
    expect(workflow).toContain("gh release create");
    expect(workflow).toContain("needs.plan.outputs.should_publish == 'true'");
    expect(workflow).toContain("gh release edit");
    expect(workflow).toContain("--draft=false");
  });

  it("synchronizes Homebrew only after successful publication or a verified manual retry", async () => {
    const workflow = await readFile(
      path.resolve(import.meta.dirname, "../../../.github/workflows/release.yml"),
      "utf8",
    );
    const publication = workflow.split("\n  publish-release:\n")[1]?.split("\n  sync-cask:\n")[0];
    expect(publication).toContain("- create-or-recover-draft");
    expect(publication).not.toMatch(/HOMEBREW_TAP_TOKEN|\n\s+- (?:sync|update)-cask/u);
    const [normal, sync] = workflow.split("\n  sync-cask:\n");
    expect(normal).not.toContain("--include-cask");
    expect(normal).not.toContain("HOMEBREW_TAP_TOKEN");
    expect(sync).toMatch(/needs:\s+- plan\s+- remote-preflight\s+- publish-release/u);
    expect(sync).toContain("!cancelled() && github.ref == 'refs/heads/main'");
    expect(sync).toContain("needs.plan.outputs.should_publish == 'true'");
    expect(sync).toContain("needs.remote-preflight.result == 'success'");
    expect(sync).toMatch(
      /needs\.publish-release\.result == 'success' \|\|\s*\(needs\.plan\.outputs\.workflow_mode == 'sync-cask' && needs\.publish-release\.result == 'skipped'\)/u,
    );
    expect(sync).toMatch(
      /Preflight narrowly scoped Homebrew tap access[\s\S]*\.permissions\.push/u,
    );
    expect(sync).toMatch(/gh release download[^\n]+needs\.plan\.outputs\.tag/u);
    expect(sync).toMatch(/--include-cask[\s\S]*plan-cask-update[\s\S]*git -C tap push/u);
  });
});
