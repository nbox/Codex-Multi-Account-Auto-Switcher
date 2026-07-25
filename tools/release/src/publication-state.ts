export type PublicationMode = "normal" | "recover-release" | "sync-cask";
export type PublicationAction =
  "create-tag-and-draft" | "create-draft-from-tag" | "reconcile-draft" | "sync-cask";

export interface ReleaseRecord {
  readonly tag: string;
  readonly state: "draft" | "published";
  readonly productOwned: boolean;
  readonly tagCommitMatches: boolean;
  readonly assets: "matching" | "repairable" | "conflicting";
}

export function planPublicationState(input: {
  readonly mode: PublicationMode;
  readonly tag: string;
  readonly tagExists: boolean;
  readonly releases: readonly ReleaseRecord[];
}): PublicationAction {
  const matching = input.releases.filter(({ tag }) => tag === input.tag);
  if (input.mode === "normal") {
    if (input.tagExists || matching.length > 0) {
      throw new Error("Normal release requires an unused tag and no matching Release");
    }
    return "create-tag-and-draft";
  }
  if (!input.tagExists) {
    throw new Error(`${input.mode} requires an existing immutable tag`);
  }
  if (matching.length > 1) {
    throw new Error("Ambiguous matching Release state");
  }
  const release = matching[0];
  if (input.mode === "recover-release") {
    if (release === undefined) return "create-draft-from-tag";
    if (release.state === "published") {
      throw new Error("Published Releases are immutable in recovery mode");
    }
    if (!release.productOwned || !release.tagCommitMatches || release.assets === "conflicting") {
      throw new Error("Draft Release identity does not match the product-owned recovery state");
    }
    return "reconcile-draft";
  }
  if (
    release === undefined ||
    release.state !== "published" ||
    !release.productOwned ||
    !release.tagCommitMatches ||
    release.assets !== "matching"
  ) {
    throw new Error("Cask sync requires one verified published Release with matching assets");
  }
  return "sync-cask";
}
