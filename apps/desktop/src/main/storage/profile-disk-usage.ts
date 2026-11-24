import * as fs from "node:fs/promises";
import path from "node:path";

const STALE_CATALOG_AGE_MS = 7 * 24 * 60 * 60_000;

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function allocatedBytes(stat: { blocks: number; size: number }): number {
  return process.platform === "win32" ? stat.size : stat.blocks * 512;
}

export async function freeStorageBytes(directory: string): Promise<number> {
  const { bavail, bsize } = await fs.statfs(directory);
  return Math.max(0, bavail * bsize);
}

export async function measureCodexProfile(root: string) {
  const resolved = await fs.realpath(root);
  const rootStat = await fs.stat(resolved);
  const totals = {
    historyBytes: 0,
    databaseBytes: 0,
    cacheBytes: 0,
    worktreeBytes: 0,
    otherBytes: 0,
  };
  const links = new Set<string>();
  const pending: Array<{ name: string; bucket?: keyof typeof totals }> = [{ name: resolved }];
  while (pending.length > 0) {
    const { name, bucket } = pending.pop()!;
    const directory = await fs.opendir(name).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (directory === null) continue;
    for await (const entry of directory) {
      if (entry.isSymbolicLink()) continue;
      const target = path.join(name, entry.name);
      const stat = await fs.lstat(target).catch((error: unknown) => {
        if (missing(error)) return null;
        throw error;
      });
      if (stat === null || stat.isSymbolicLink() || stat.dev !== rootStat.dev) continue;
      const group =
        bucket ??
        (/^(sessions|archived_sessions)$/u.test(entry.name)
          ? "historyBytes"
          : /^(sqlite$|.*\.(?:sqlite\d*|db)(?:-(?:wal|shm|journal))?$)/u.test(entry.name)
            ? "databaseBytes"
            : entry.name === "cache"
              ? "cacheBytes"
              : entry.name === "worktrees"
                ? "worktreeBytes"
                : "otherBytes");
      if (stat.isDirectory()) pending.push({ name: target, bucket: group });
      if (!stat.isFile() && !stat.isDirectory()) continue;
      if (stat.isFile() && stat.nlink > 1) {
        const key = `${String(stat.dev)}:${String(stat.ino)}`;
        if (links.has(key)) continue;
        links.add(key);
      }
      totals[group] += allocatedBytes(stat);
    }
  }
  return {
    ...totals,
    totalBytes: Object.values(totals).reduce((sum, bytes) => sum + bytes, 0),
    freeBytes: await freeStorageBytes(resolved),
  };
}

async function remoteCatalogDirectory(root: string) {
  const realRoot = await fs.realpath(root);
  const cache = path.join(realRoot, "cache");
  const directory = path.join(cache, "remote_plugin_catalog");
  try {
    const [rootStat, cacheStat, stat] = await Promise.all([
      fs.stat(realRoot),
      fs.lstat(cache),
      fs.lstat(directory),
    ]);
    if (
      cacheStat.isDirectory() &&
      stat.isDirectory() &&
      stat.dev === rootStat.dev &&
      (await fs.realpath(directory)) === directory
    ) {
      return { directory, stat };
    }
  } catch (error) {
    if (!missing(error)) throw error;
  }
  return null;
}

export async function staleCatalogSelection(root: string, now: number) {
  const parent = await remoteCatalogDirectory(root);
  if (parent === null) return [];
  const entries = await fs.readdir(parent.directory, { withFileTypes: true });
  const approved = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^[a-f0-9]{16}\.json$/u.test(entry.name)) continue;
    const stat = await fs.lstat(path.join(parent.directory, entry.name)).catch((error: unknown) => {
      if (missing(error)) return null;
      throw error;
    });
    if (stat?.isFile() && stat.nlink === 1 && now - stat.mtimeMs >= STALE_CATALOG_AGE_MS) {
      approved.push({
        name: entry.name,
        directory: parent.directory,
        directoryInode: parent.stat.ino,
        device: stat.dev,
        inode: stat.ino,
        mtime: stat.mtimeMs,
        ctime: stat.ctimeMs,
        bytes: stat.size,
        allocated: allocatedBytes(stat),
      });
    }
  }
  return approved;
}

export type StaleCatalogSelection = Awaited<ReturnType<typeof staleCatalogSelection>>;

export async function cleanStaleCatalog(
  root: string,
  approved: StaleCatalogSelection,
  now: number,
) {
  let cacheDeletedBytes = 0;
  let cacheFailedCount = 0;
  const current = new Map(
    (await staleCatalogSelection(root, now)).map((entry) => [entry.name, entry]),
  );
  for (const entry of approved) {
    const found = current.get(entry.name);
    if (
      found === undefined ||
      found.directory !== entry.directory ||
      found.directoryInode !== entry.directoryInode ||
      found.device !== entry.device ||
      found.inode !== entry.inode ||
      found.mtime !== entry.mtime ||
      found.ctime !== entry.ctime ||
      found.bytes !== entry.bytes
    ) {
      cacheFailedCount++;
      continue;
    }
    try {
      const parent = await remoteCatalogDirectory(root);
      const target = path.join(found.directory, found.name);
      const stat = await fs.lstat(target);
      if (
        parent?.directory !== found.directory ||
        parent.stat.ino !== found.directoryInode ||
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.dev !== found.device ||
        stat.ino !== found.inode ||
        stat.ctimeMs !== found.ctime ||
        stat.mtimeMs !== found.mtime ||
        stat.size !== found.bytes
      ) {
        cacheFailedCount++;
        continue;
      }
      await fs.unlink(target);
      cacheDeletedBytes += found.allocated;
    } catch {
      cacheFailedCount++;
    }
  }
  return { cacheDeletedBytes, cacheFailedCount };
}
