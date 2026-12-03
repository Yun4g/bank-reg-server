import { Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { MAX_RUNS, RunHistoryStore, RunListQuery, RunRecord, runRecordSchema } from './run-record';

/** The file operations used, injectable so tests can observe or break them. */
export type FsOps = Pick<
  typeof fs,
  'openSync' | 'writeSync' | 'fsyncSync' | 'closeSync' | 'renameSync' | 'rmSync' | 'existsSync' | 'readFileSync' | 'copyFileSync'
>;

/**
 * Run history in STATE_DIR/runs.json (newest first), used when no database is
 * configured, e.g. a CLI run on a machine without DATABASE_URL.
 *
 * Writes are crash-safe: the new content is written and fsynced to a
 * temporary file in the same folder, then renamed over runs.json. A rename
 * within one folder replaces the file in a single step, so a crash leaves
 * either the old file or the new one, never a half-written one.
 */
export class FileRunHistoryStore implements RunHistoryStore {
  readonly kind = 'file' as const;
  private readonly log = new Logger('RunHistory');
  /** Serialises appends made by this process. */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly fsOps: FsOps = fs,
  ) {}

  static inDir(dir: string, fsOps: FsOps = fs): FileRunHistoryStore {
    return new FileRunHistoryStore(path.resolve(dir, 'runs.json'), fsOps);
  }

  append(record: RunRecord): Promise<void> {
    const next = this.queue.then(() => {
      const runs = [record, ...this.readAll().filter((r) => r.id !== record.id)].slice(0, MAX_RUNS);
      this.writeAtomic(JSON.stringify(runs, null, 2));
    });
    // Keep the queue alive even if this append fails.
    this.queue = next.catch(() => undefined);
    return next;
  }

  async list(query: RunListQuery): Promise<RunRecord[]> {
    await this.queue;
    const wanted = query.regulators ? new Set(query.regulators) : null;
    return this.readAll()
      .filter((r) => !wanted || wanted.has(r.regulator))
      .slice(0, query.limit);
  }

  async get(id: string): Promise<RunRecord | null> {
    await this.queue;
    return this.readAll().find((r) => r.id === id) ?? null;
  }

  private readAll(): RunRecord[] {
    if (!this.fsOps.existsSync(this.file)) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.fsOps.readFileSync(this.file, 'utf-8'));
    } catch (e) {
      // Should not happen thanks to the atomic write, but never lose the evidence.
      const backup = `${this.file}.corrupt-${Date.now()}`;
      this.fsOps.copyFileSync(this.file, backup);
      this.log.error(`runs.json could not be parsed (${String(e)}); copied to ${backup} and starting fresh.`);
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const runs: RunRecord[] = [];
    for (const entry of parsed) {
      const r = runRecordSchema.safeParse(entry);
      if (r.success) runs.push(r.data);
    }
    // Newest first, regardless of how the file was written.
    return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  private writeAtomic(content: string): void {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      const fd = this.fsOps.openSync(tmp, 'w');
      try {
        this.fsOps.writeSync(fd, content, null, 'utf-8');
        this.fsOps.fsyncSync(fd);
      } finally {
        this.fsOps.closeSync(fd);
      }
      this.fsOps.renameSync(tmp, this.file);
    } catch (e) {
      this.fsOps.rmSync(tmp, { force: true });
      throw e;
    }
  }
}
