import { lstat } from "node:fs/promises";
import path from "node:path";

export const NATIVE_PROFILE_REPAIR_JOURNAL = "native-profile-repair.active.json";

/** Presence is enough: a partial, unreadable or malformed journal cannot grant access. */
export async function assertNoPendingNativeProfileRepair(
  integrationDirectory: string,
  stat: (target: string) => Promise<unknown> = lstat,
): Promise<void> {
  try {
    await stat(path.join(integrationDirectory, NATIVE_PROFILE_REPAIR_JOURNAL));
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
      return;
    throw new Error("Native profile repair status could not be verified; no changes are allowed", {
      cause: error,
    });
  }
  throw new Error(
    "Native profile repair is incomplete; resume the reviewed offline repair before starting Switcher or changing configuration",
  );
}
