import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { makeRun } from '../test-utils/db';
import { FileRunHistoryStore, FsOps } from './file-run-history.store';
import { MAX_RUNS } from './run-record';

describe('FileRunHistoryStore', () => {
  let dir: string;
  let file: string;
  let store: FileRunHistoryStore;
  let ops: FsOps;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'));
    file = path.join(dir, 'runs.json');
    ops = {
      ...fs,
      openSync: jest.fn(fs.openSync),
      fsyncSync: jest.fn(fs.fsyncSync),
      renameSync: jest.fn(fs.renameSync),
    } as FsOps;
    store = FileRunHistoryStore.inDir(dir, ops);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('appends runs and lists them newest first', async () => {
    const a = makeRun({ regulator: 'ghana' });
    const b = makeRun({ regulator: 'kenya' });
    await store.append(a);
    await store.append(b);

    expect((await store.list({ limit: 50 })).map((r) => r.id)).toEqual([b.id, a.id]);
    expect(await store.get(a.id)).toEqual(a);
    expect(await store.get('00000000-0000-4000-8000-ffffffffffff')).toBeNull();
  });

  it('filters by regulator and honours the limit', async () => {
    for (let i = 0; i < 5; i++) await store.append(makeRun({ regulator: i % 2 ? 'kenya' : 'ghana' }));
    const ghana = await store.list({ regulators: ['ghana'], limit: 50 });
    expect(ghana).toHaveLength(3);
    expect(ghana.every((r) => r.regulator === 'ghana')).toBe(true);
    expect(await store.list({ limit: 2 })).toHaveLength(2);
    expect(await store.list({ regulators: [], limit: 50 })).toHaveLength(0);
  });

  it(`keeps only the latest ${MAX_RUNS} runs`, async () => {
    const runs = Array.from({ length: MAX_RUNS + 7 }, () => makeRun());
    for (const r of runs) await store.append(r);

    const stored = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown[];
    expect(stored).toHaveLength(MAX_RUNS);
    const listed = await store.list({ limit: 1000 });
    expect(listed[0].id).toBe(runs[runs.length - 1].id);
    // The 7 oldest were dropped.
    expect(listed.find((r) => r.id === runs[6].id)).toBeUndefined();
    expect(listed.find((r) => r.id === runs[7].id)).toBeDefined();
  }, 60_000);

  it('writes through a temporary file in the same folder, then renames it', async () => {
    const openSpy = ops.openSync as jest.Mock;
    const fsyncSpy = ops.fsyncSync as jest.Mock;
    const renameSpy = ops.renameSync as jest.Mock;

    await store.append(makeRun());

    expect(renameSpy).toHaveBeenCalledTimes(1);
    const [from, to] = renameSpy.mock.calls[0];
    expect(to).toBe(file);
    expect(String(from)).toMatch(/runs\.json\.\d+\.\d+\.tmp$/);
    expect(path.dirname(String(from))).toBe(dir);
    expect(openSpy).toHaveBeenCalledWith(from, 'w');
    expect(fsyncSpy).toHaveBeenCalled();
    // No temporary file is left behind.
    expect(fs.readdirSync(dir)).toEqual(['runs.json']);
  });

  it('leaves the previous file intact if the write fails before the rename', async () => {
    const first = makeRun();
    await store.append(first);
    const before = fs.readFileSync(file, 'utf-8');

    (ops.renameSync as jest.Mock).mockImplementationOnce(() => {
      throw new Error('simulated crash');
    });
    await expect(store.append(makeRun())).rejects.toThrow('simulated crash');

    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
    expect(fs.readdirSync(dir)).toEqual(['runs.json']);
    // The store still works afterwards.
    await store.append(makeRun());
    expect(await store.list({ limit: 10 })).toHaveLength(2);
  });

  it('keeps a copy of an unreadable file and starts fresh', async () => {
    fs.writeFileSync(file, '{ not json');
    await store.append(makeRun());
    const names = fs.readdirSync(dir);
    expect(names.some((n) => n.startsWith('runs.json.corrupt-'))).toBe(true);
    expect(await store.list({ limit: 10 })).toHaveLength(1);
  });
});
