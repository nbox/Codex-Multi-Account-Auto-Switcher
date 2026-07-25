import type { Session, WebContents } from "electron";

import { describe, expect, it, vi } from "vitest";

import { installDefaultDenyPermissionPolicy } from "./session-security.js";

describe("installDefaultDenyPermissionPolicy", () => {
  it("installs request and check handlers that deny every permission", () => {
    let checkHandler: Parameters<Session["setPermissionCheckHandler"]>[0] | undefined;
    let requestHandler: Parameters<Session["setPermissionRequestHandler"]>[0] | undefined;
    installDefaultDenyPermissionPolicy({
      setPermissionCheckHandler(handler) {
        checkHandler = handler;
      },
      setPermissionRequestHandler(handler) {
        requestHandler = handler;
      },
    });

    expect(checkHandler?.(null, "geolocation", "https://example.com", { isMainFrame: true })).toBe(
      false,
    );
    const callback = vi.fn();
    requestHandler?.({} as WebContents, "media", callback, {
      isMainFrame: true,
      requestingUrl: "https://example.com",
    });
    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
  });
});
