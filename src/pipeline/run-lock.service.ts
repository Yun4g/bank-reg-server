import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DB, Db } from '../db/database';

/** Longest a run may hold its lease without renewing it. A crashed process frees the regulator after this. */
export const LOCK_TTL_MS = 30 * 60_000;


@Injectable()
export class RunLockService {
  private readonly log = new Logger('RunLock');
  private readonly local = new Set<string>();
  /** Identifies this process in run_locks.holder. */
  readonly processId = `${process.pid}-${randomUUID().slice(0, 8)}`;

  constructor(@Inject(DB) private readonly db: Db | null) {}

  /** Takes the lease if it is free or expired. Returns a release function, or null when held elsewhere. */
  async acquire(key: string, ttlMs = LOCK_TTL_MS): Promise<(() => Promise<void>) | null> {
    if (this.local.has(key)) return null;
    if (!this.db) {
      this.local.add(key);
      return async () => {
        this.local.delete(key);
      };
    }
    const holder = `${this.processId}:${randomUUID().slice(0, 8)}`;
    const seconds = Math.max(1, Math.round(ttlMs / 1000));
    const rows = await this.db.$queryRaw<Array<{ holder: string }>>`
      insert into run_locks (regulator_key, holder, locked_until, acquired_at)
      values (${key}, ${holder}, now() + make_interval(secs => ${seconds}), now())
      on conflict (regulator_key) do update
        set holder = excluded.holder, locked_until = excluded.locked_until, acquired_at = excluded.acquired_at
        where run_locks.locked_until < now()
      returning holder`;
    if (!rows.length || rows[0].holder !== holder) return null;
    this.local.add(key);
    return async () => {
      this.local.delete(key);
      try {
        await this.db!.runLock.deleteMany({ where: { regulatorKey: key, holder } });
      } catch (e) {
        this.log.error(`Could not release the lock for ${key}: ${(e as Error).message}. It expires on its own.`);
      }
    };
  }

  /** True while this process, or another one with a live lease, is running the regulator. */
  async isLocked(key: string): Promise<boolean> {
    if (this.local.has(key)) return true;
    if (!this.db) return false;
    const row = await this.db.runLock.findUnique({ where: { regulatorKey: key } });
    return !!row && row.lockedUntil.getTime() > Date.now();
  }
}
