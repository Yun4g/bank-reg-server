import { parseBlockDate } from './listing.fetcher';
import { PLATFORM_MONITORS } from '../../config/platform-monitors';
import { monitorSourceSchema } from '../../monitoring/monitor-config.schema';
import { configToMonitor, monitorToConfig } from '../../monitoring/monitor-mapping';

const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

describe('parseBlockDate', () => {
  it('reads numeric dates day first by default (unchanged behaviour)', () => {
    expect(iso(parseBlockDate('11-08-2026'))).toBe('2026-08-11');
    expect(iso(parseBlockDate('Publicado 05/12/2025'))).toBe('2025-12-05');
  });

  it('reads numeric dates month first when configured (NFIU)', () => {
    expect(iso(parseBlockDate('12/17/2024 3:39:19 PM.', 'mdy'))).toBe('2024-12-17');
    expect(iso(parseBlockDate('5/12/2025 3:39:19 PM.', 'mdy'))).toBe('2025-05-12');
  });

  it('reads month names either way round (NDIC)', () => {
    expect(iso(parseBlockDate('October 2, 2026'))).toBe('2026-10-02');
    expect(iso(parseBlockDate('2nd Oct 2026'))).toBe('2026-10-02');
    expect(iso(parseBlockDate('24 November 2026'))).toBe('2026-11-24');
  });

  it('returns null for anything else', () => {
    expect(parseBlockDate('Year Published: 2021')).toBeNull();
    expect(parseBlockDate('31-02-2026')).toBeNull();
  });
});

describe('platform monitors', () => {
  it.each(Object.keys(PLATFORM_MONITORS))('%s validates and round-trips through the database form', (key) => {
    const cfg = PLATFORM_MONITORS[key];
    const row = configToMonitor(key, cfg);
    expect(() => monitorSourceSchema.parse(row.source)).not.toThrow();
    const none = { require: [], hard_exclude: [], instrument: [], noise: [] };
    const back = monitorToConfig({ regulatorKey: key, ...row.settings, source: row.source }, none);
    expect(back.listingPages).toEqual(cfg.listingPages);
    expect(back.feeds).toEqual(cfg.feeds);
    expect(back.jsonSources).toEqual(cfg.jsonSources);
  });

  it('keeps whole-word matching for short keywords', () => {
    const { keywords } = configToMonitor('nigeria-nfiu', PLATFORM_MONITORS['nigeria-nfiu']);
    expect(keywords).toContainEqual({ kind: 'instrument', keyword: 'act', match: 'word' });
    expect(keywords).toContainEqual({ kind: 'instrument', keyword: 'advisory', match: 'contains' });
  });
});
