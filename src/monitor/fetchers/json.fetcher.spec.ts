import { slashDate } from './json.fetcher';

describe('slashDate (CBN dd/mm/yyyy)', () => {
  it('reads day/month/year', () => {
    expect(slashDate('02/12/2026', 'dmy')?.toISOString().slice(0, 10)).toBe('2026-12-02');
  });
  it('reads month/day/year', () => {
    expect(slashDate('02/12/2026', 'mdy')?.toISOString().slice(0, 10)).toBe('2026-02-12');
  });
  it('rejects impossible dates and leaves slash dates alone without a format', () => {
    expect(slashDate('31/02/2026', 'dmy')).toBeNull();
    expect(slashDate('02/12/2026')).toBeNull();
    expect(slashDate('', 'dmy')).toBeNull();
  });
});
