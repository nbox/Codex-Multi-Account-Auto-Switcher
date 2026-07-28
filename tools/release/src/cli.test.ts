import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

describe("release planner CLI", () => {
  it("keeps the workflow in fixture-only dry-run mode", async () => {
    const workflow = await readFile(
      path.resolve(import.meta.dirname, "../../../.github/workflows/release.yml"),
      "utf8",
    );
    expect(workflow).toContain("Release (dry-run until public enablement)");
    expect(workflow).toContain("publication gate");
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
    expect(workflow).toContain("HOMEBREW_TAP_TOKEN");
    expect(workflow).toContain("gh release edit");
    expect(workflow).toContain("--draft=false");
  });
});
