import type { Session } from "electron";

type PermissionSession = Pick<Session, "setPermissionCheckHandler" | "setPermissionRequestHandler">;

export function installDefaultDenyPermissionPolicy(session: PermissionSession): void {
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
}
