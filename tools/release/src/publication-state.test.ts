import { describe, expect, it } from "vitest";

import { planPublicationState, type ReleaseRecord } from "./publication-state.js";

const verifiedDraft: ReleaseRecord = {
  tag: "v1.0.0",
  state: "draft",
  productOwned: true,
  tagCommitMatches: true,
  assets: "repairable",
};

describe("release publication state planner", () => {
  it("allows the normal path only from a completely unused version", () => {
    expect(
      planPublicationState({
        mode: "normal",
        tag: "v1.0.0",
        tagExists: false,
        releases: [],
      }),
    ).toBe("create-tag-and-draft");
    expect(() =>
      planPublicationState({
        mode: "normal",
        tag: "v1.0.0",
        tagExists: true,
        releases: [],
      }),
    ).toThrow("unused tag");
  });

  it("recovers only one matching product-owned draft or a missing draft", () => {
    expect(
      planPublicationState({
        mode: "recover-release",
        tag: "v1.0.0",
        tagExists: true,
        releases: [],
      }),
    ).toBe("create-draft-from-tag");
    expect(
      planPublicationState({
        mode: "recover-release",
        tag: "v1.0.0",
        tagExists: true,
        releases: [verifiedDraft],
      }),
    ).toBe("reconcile-draft");
    expect(() =>
      planPublicationState({
        mode: "recover-release",
        tag: "v1.0.0",
        tagExists: true,
        releases: [verifiedDraft, verifiedDraft],
      }),
    ).toThrow("Ambiguous");
    expect(() =>
      planPublicationState({
        mode: "recover-release",
        tag: "v1.0.0",
        tagExists: true,
        releases: [{ ...verifiedDraft, state: "published" }],
      }),
    ).toThrow("immutable");
  });

  it("syncs Cask only from one verified published Release", () => {
    expect(
      planPublicationState({
        mode: "sync-cask",
        tag: "v1.0.0",
        tagExists: true,
        releases: [
          {
            ...verifiedDraft,
            state: "published",
            assets: "matching",
          },
        ],
      }),
    ).toBe("sync-cask");
    expect(() =>
      planPublicationState({
        mode: "sync-cask",
        tag: "v1.0.0",
        tagExists: true,
        releases: [verifiedDraft],
      }),
    ).toThrow("verified published");
  });
});
