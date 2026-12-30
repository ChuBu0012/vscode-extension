import * as fs from 'fs/promises';
import * as path from 'path';
import { ProviderSnapshot } from '../types';

export const DEFAULT_POLL_LEASE_MS = 30_000;

export interface SnapshotCacheData {
  version: 1;
  updatedAtMs: number;
  windowId: string;
  snapshots: ProviderSnapshot[];
}

interface PollLeaseData {
  ownerId: string;
  expiresAtMs: number;
}

function isValidSnapshotCache(val: unknown): val is SnapshotCacheData {
  if (!val || typeof val !== 'object') {
    return false;
  }
  const c = val as Partial<SnapshotCacheData>;
  return (
    c.version === 1 &&
    typeof c.updatedAtMs === 'number' &&
    Number.isFinite(c.updatedAtMs) &&
    typeof c.windowId === 'string' &&
    Array.isArray(c.snapshots)
  );
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const serialized = JSON.stringify(data);
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeFile(tmpPath, serialized, 'utf8');
  try {
    await fs.rename(tmpPath, filePath);
  } catch {
    // Fallback for Windows file-locking edge cases
    await fs.writeFile(filePath, serialized, 'utf8');
    await fs.rm(tmpPath, { force: true });
  }
}

/**
 * Shared Snapshot Cache + Cross-Window Polling Lease stored in `globalStorageUri`.
 * - Enables instant (< 50ms) startup hydration across reloads/restarts.
 * - Coordinates multiple open VS Code / Antigravity windows so background auto-polls
 *   do not multiply API calls (preventing Claude 429 and unnecessary Groq probes).
 */
export class SnapshotCacheStore {
  public readonly cachePath: string;
  public readonly leasePath: string;

  constructor(private readonly storageDir: string) {
    this.cachePath = path.join(storageDir, 'snapshot-cache.json');
    this.leasePath = path.join(storageDir, 'poll-lease.json');
  }

  async readCachedSnapshots(): Promise<SnapshotCacheData | null> {
    try {
      const raw = await fs.readFile(this.cachePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      return isValidSnapshotCache(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  async writeSnapshots(
    snapshots: ProviderSnapshot[],
    windowId: string,
    nowMs = Date.now()
  ): Promise<void> {
    const payload: SnapshotCacheData = {
      version: 1,
      updatedAtMs: nowMs,
      windowId,
      snapshots,
    };
    await atomicWriteJson(this.cachePath, payload);
  }

  isCacheFresh(cache: SnapshotCacheData | null, maxAgeMs: number, nowMs = Date.now()): boolean {
    if (!cache || cache.snapshots.length === 0) {
      return false;
    }
    const age = nowMs - cache.updatedAtMs;
    return age >= 0 && age < Math.max(1000, maxAgeMs);
  }

  async tryAcquirePollLease(
    windowId: string,
    leaseMs = DEFAULT_POLL_LEASE_MS,
    nowMs = Date.now()
  ): Promise<boolean> {
    const nextLease: PollLeaseData = {
      ownerId: windowId,
      expiresAtMs: nowMs + leaseMs,
    };

    try {
      await fs.mkdir(this.storageDir, { recursive: true });
    } catch {
      return false;
    }

    const attemptExclusiveCreate = async (): Promise<'acquired' | 'exists' | 'error'> => {
      try {
        const handle = await fs.open(this.leasePath, 'wx');
        try {
          await handle.writeFile(JSON.stringify(nextLease), 'utf8');
        } finally {
          await handle.close();
        }
        return 'acquired';
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        return code === 'EEXIST' ? 'exists' : 'error';
      }
    };

    const first = await attemptExclusiveCreate();
    if (first === 'acquired') {
      return true;
    }
    if (first === 'error') {
      return false;
    }

    // Lease file exists — inspect whether it belongs to us, is active, or is stale.
    let stale = false;
    try {
      const raw = await fs.readFile(this.leasePath, 'utf8');
      if (!raw.trim()) {
        // Guard against tiny window between wx create and writeFile completion.
        const stat = await fs.stat(this.leasePath);
        stale = Date.now() - stat.mtimeMs > 2000;
      } else {
        const existing = JSON.parse(raw) as Partial<PollLeaseData>;
        if (
          existing &&
          typeof existing.ownerId === 'string' &&
          typeof existing.expiresAtMs === 'number'
        ) {
          if (existing.ownerId === windowId) {
            await atomicWriteJson(this.leasePath, nextLease);
            return true;
          }
          if (existing.expiresAtMs > nowMs) {
            return false;
          }
          stale = true;
        } else {
          stale = true;
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        stale = true;
      } else {
        try {
          const stat = await fs.stat(this.leasePath);
          stale = Date.now() - stat.mtimeMs > 2000;
        } catch {
          stale = true;
        }
      }
    }

    if (!stale) {
      return false;
    }

    // Best-effort stale lease cleanup, then race cleanly via atomic O_CREAT|O_EXCL.
    await fs.rm(this.leasePath, { force: true }).catch(() => undefined);
    const retry = await attemptExclusiveCreate();
    return retry === 'acquired';
  }

  async releasePollLease(windowId: string): Promise<void> {
    try {
      const raw = await fs.readFile(this.leasePath, 'utf8');
      const existing = JSON.parse(raw) as Partial<PollLeaseData>;
      if (existing?.ownerId === windowId) {
        await fs.rm(this.leasePath, { force: true });
      }
    } catch {
      // Best-effort cleanup
    }
  }
}
