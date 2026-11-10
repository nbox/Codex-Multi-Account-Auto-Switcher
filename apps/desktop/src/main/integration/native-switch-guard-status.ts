import type { RefreshTransitionBarrierState } from "@codex-switcher/auth";
import { IPC_API_VERSION, type NativeSwitchGuardStatusResponse } from "@codex-switcher/shared-ipc";

import type { NativeAuthModeManager } from "./native-auth-mode.js";

export async function nativeSwitchGuardStatus(input: {
  readonly barrierState: () => RefreshTransitionBarrierState;
  readonly nativeAuthMode: Pick<NativeAuthModeManager, "status" | "interfaceAccountId">;
}): Promise<NativeSwitchGuardStatusResponse> {
  const barrier = input.barrierState();
  if (barrier === "draining") return { apiVersion: IPC_API_VERSION, state: "refresh-draining" };
  if (barrier === "frozen") return { apiVersion: IPC_API_VERSION, state: "switching" };
  try {
    const status = await input.nativeAuthMode.status({ readOnly: true });
    if (status.errorCode === "native-profile-changed") {
      return { apiVersion: IPC_API_VERSION, state: "profile-unverified" };
    }
    if (
      status.mode === "automatic-router" &&
      status.available &&
      status.errorCode === null &&
      input.nativeAuthMode.interfaceAccountId() === null
    ) {
      return { apiVersion: IPC_API_VERSION, state: "interface-account-unset" };
    }
    const ownerUnverified = status.observedAccount?.state === "unmanaged";
    return {
      apiVersion: IPC_API_VERSION,
      state:
        status.available && status.errorCode === null && !ownerUnverified
          ? "ready"
          : "ownership-unverified",
    };
  } catch {
    return { apiVersion: IPC_API_VERSION, state: "ownership-unverified" };
  }
}
