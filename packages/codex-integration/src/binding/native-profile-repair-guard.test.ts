import { describe, it, expect, vi } from "vitest";
import { assertNoPendingNativeProfileRepair } from "./native-profile-repair-guard.js";

describe("native profile repair presence gate", () => {
  it("allows only a confirmed missing journal", async () => {
    await expect(
      assertNoPendingNativeProfileRepair("/synthetic/integration", () =>
        Promise.reject(Object.assign(new Error("missing"), { code: "ENOENT" })),
      ),
    ).resolves.toBeUndefined();
  });
  it.each([{}, { isSymbolicLink: () => true }, { isDirectory: () => true }])(
    "refuses every present journal shape %#",
    async (stat) => {
      const probe = vi.fn().mockResolvedValue(stat);
      await expect(
        assertNoPendingNativeProfileRepair("/synthetic/integration", probe),
      ).rejects.toThrow("Native profile repair is incomplete");
      expect(probe).toHaveBeenCalledWith(
        "/synthetic/integration/native-profile-repair.active.json",
      );
    },
  );
  it.each([new Error("denied"), null, Object.assign(new Error("permission"), { code: "EPERM" })])(
    "fails closed when journal presence cannot be verified %#",
    async (error) => {
      const stat = () => {
        // Negative fixture: an injected filesystem may reject without an Error instance.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject(error);
      };
      await expect(
        assertNoPendingNativeProfileRepair("/synthetic/integration", stat),
      ).rejects.toThrow("status could not be verified");
    },
  );
});
