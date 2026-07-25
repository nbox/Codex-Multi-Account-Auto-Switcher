import { safeStorage } from "electron";

import { SafeStorageMasterKeyProtector } from "./safe-storage-master-key-protector.js";

export function createElectronSafeStorageKeyProtector(): SafeStorageMasterKeyProtector {
  return new SafeStorageMasterKeyProtector(safeStorage);
}
