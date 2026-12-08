import { REGULATORS } from '../config/regulators.config';
import { workflowCron } from '../db/import-monitors';
import { keywordMatches } from '../monitor/classifier.service';
import { KeywordRuleLike, resolveKeywords } from './keyword-resolver';
import { createKeywordRuleSchema, createTenantKeywordRuleSchema } from './keyword-rules.dto';
import { monitorSettingsSchema, monitorSourceSchema, saveMonitorSchema } from './monitor-config.schema';
import { configToMonitor, monitorToConfig } from './monitor-mapping';
import { normalise } from '../test-utils/regulator-config';

const rule = (over: Partial<KeywordRuleLike>): KeywordRuleLike => ({
  scope: 'regulator',
  regulatorKey: 'ghana',
  tenantId: null,
  kind: 'noise',
  effect: 'add',
  keyword: 'x',
  match: 'contains',
  active: true,
  ...over,
});

describe('monitoring configuration: code file <-> database', () => {
  it.each(Object.keys(REGULATORS))('%s round-trips to exactly the same configuration', (key) => {
    const original = REGULATORS[key];
    const { source, settings, keywords } = configToMonitor(key, original, workflowCron(key));

    // What the importer writes must also pass the admin API's validation.
    expect(monitorSourceSchema.safeParse(source).error?.issues ?? []).toEqual([]);
    expect(monitorSettingsSchema.safeParse(settings).error?.issues ?? []).toEqual([]);

    // Database -> config, through the real keyword resolver.
    const rules = keywords.map((k) => rule({ regulatorKey: key, kind: k.kind, keyword: k.keyword }));
    const resolved = resolveKeywords(rules, { regulatorKey: key, useGlobalKeywords: settings.useGlobalKeywords });
    const back = monitorToConfig({ regulatorKey: key, source: JSON.parse(JSON.stringify(source)), ...settings }, resolved);

    expect(normalise(back)).toEqual(normalise(original));
  });

  it('imports each regulator\'s GitHub Actions schedule', () => {
    expect(workflowCron('ghana')).toBe('0 7,15 * * *');
    expect(workflowCron('atlantis')).toBeNull();
  });

  it('keeps meaningful trailing spaces in imported keywords', () => {
    const { keywords } = configToMonitor('uk', REGULATORS.uk);
    expect(keywords).toContainEqual({ kind: 'require', keyword: 'pra ', match: 'contains' });
  });

  it('protects the tuned production lists from platform-wide keywords', () => {
    expect(configToMonitor('ghana', REGULATORS.ghana).settings.useGlobalKeywords).toBe(false);
  });
});

describe('keyword layering', () => {
  const target = { regulatorKey: 'ghana', useGlobalKeywords: true };

  it('combines global, regulator and tenant rules in that order', () => {
    const k = resolveKeywords(
      [
        rule({ scope: 'global', regulatorKey: null, keyword: 'speech' }),
        rule({ keyword: 'gold coin' }),
        rule({ keyword: 'other regulator', regulatorKey: 'kenya' }),
        rule({ scope: 'tenant', regulatorKey: null, tenantId: 't1', keyword: 'fintech', kind: 'instrument' }),
        rule({ scope: 'tenant', regulatorKey: null, tenantId: 't2', keyword: 'someone else' }),
      ],
      { ...target, tenantId: 't1' },
    );
    expect(k.noise).toEqual(['speech', 'gold coin']);
    expect(k.instrument).toEqual(['fintech']);
    expect(k.require).toEqual([]);
  });

  it('lets a regulator switch off a global keyword, and a bank switch off a platform keyword', () => {
    const rules = [
      rule({ scope: 'global', regulatorKey: null, keyword: 'speech' }),
      rule({ scope: 'global', regulatorKey: null, keyword: 'tender' }),
      rule({ keyword: 'speech', effect: 'suppress' }),
      rule({ keyword: 'gold coin' }),
      rule({ scope: 'tenant', regulatorKey: null, tenantId: 't1', keyword: 'gold coin', effect: 'suppress' }),
    ];
    expect(resolveKeywords(rules, target).noise).toEqual(['tender', 'gold coin']);
    expect(resolveKeywords(rules, { ...target, tenantId: 't1' }).noise).toEqual(['tender']);
  });

  it('applies a bank\'s regulator-specific rules only to that regulator', () => {
    const rules = [rule({ scope: 'tenant', tenantId: 't1', regulatorKey: 'ghana', keyword: 'cedi' })];
    expect(resolveKeywords(rules, { ...target, tenantId: 't1' }).noise).toEqual(['cedi']);
    expect(resolveKeywords(rules, { regulatorKey: 'kenya', useGlobalKeywords: true, tenantId: 't1' }).noise).toEqual([]);
  });

  it('skips global rules when the regulator opts out, and ignores inactive rules', () => {
    const rules = [rule({ scope: 'global', regulatorKey: null, keyword: 'speech' }), rule({ keyword: 'old', active: false })];
    expect(resolveKeywords(rules, { regulatorKey: 'ghana', useGlobalKeywords: false }).noise).toEqual([]);
  });

  it('returns whole-word rules in object form', () => {
    expect(resolveKeywords([rule({ keyword: 'act', match: 'word' })], target).noise).toEqual([{ keyword: 'act', match: 'word' }]);
  });
});

describe('keyword matching', () => {
  it('matches anywhere for plain strings, as before', () => {
    expect(keywordMatches('action plan', 'act')).toBe(true);
    expect(keywordMatches('action plan', 'act ')).toBe(false);
    // The trailing-space trick only guards the end of the word: why "word" exists.
    expect(keywordMatches('impact assessment', 'act ')).toBe(true);
  });

  it('matches whole words only for match "word", including accented text', () => {
    const w = { keyword: 'act', match: 'word' as const };
    expect(keywordMatches('banking act 2026', w)).toBe(true);
    expect(keywordMatches('impact assessment', w)).toBe(false);
    expect(keywordMatches('the act.', w)).toBe(true);
    expect(keywordMatches('communiqué de presse', { keyword: 'communiqué', match: 'word' })).toBe(true);
    expect(keywordMatches('communiqués', { keyword: 'communiqué', match: 'word' })).toBe(false);
  });

  it('treats regex characters in keywords literally', () => {
    expect(keywordMatches('s&p global rating', { keyword: 's&p', match: 'word' })).toBe(true);
    expect(keywordMatches('a (b) c', { keyword: '(b)', match: 'contains' })).toBe(true);
  });
});

describe('admin input validation', () => {
  const ghana = configToMonitor('ghana', REGULATORS.ghana);

  it('accepts a complete configuration and fills in default settings', () => {
    const r = saveMonitorSchema.parse({ source: ghana.source });
    expect(r.settings).toMatchObject({ silentFirstRun: true, daysLookback: 90, useGlobalKeywords: true, bulkThreshold: 5 });
  });

  it.each([
    ['no source at all', { ...ghana.source, feeds: [], listingPage: undefined, listingLinkPattern: undefined }],
    ['a broken regex', { ...ghana.source, listingLinkPattern: '([unclosed' }],
    ['a certificate outside certs/', { ...ghana.source, caBundle: '../../etc/passwd.pem' }],
    ['a non-http URL', { ...ghana.source, baseUrl: 'file:///etc/passwd' }],
    ['an unknown field', { ...ghana.source, stateFile: 'x' }],
  ])('rejects %s', (_label, source) => {
    expect(saveMonitorSchema.safeParse({ source }).success).toBe(false);
  });

  it.each([
    [{ flagColors: ['red'] }],
    [{ scheduleCron: 'every day' }],
    [{ legacyStateFile: '../seen.json' }],
    [{ daysLookback: 0 }],
  ])('rejects settings %j', (settings) => {
    expect(saveMonitorSchema.safeParse({ source: ghana.source, settings }).success).toBe(false);
  });

  it('checks keyword rule scope fields', () => {
    const base = { kind: 'noise', keyword: 'Speech' };
    expect(createKeywordRuleSchema.parse({ ...base, scope: 'global' }).keyword).toBe('speech');
    expect(createKeywordRuleSchema.safeParse({ ...base, scope: 'global', regulatorKey: 'ghana' }).success).toBe(false);
    expect(createKeywordRuleSchema.safeParse({ ...base, scope: 'regulator' }).success).toBe(false);
    expect(createKeywordRuleSchema.safeParse({ ...base, scope: 'tenant' }).success).toBe(false);
    expect(createKeywordRuleSchema.safeParse({ ...base, scope: 'global', keyword: '   ' }).success).toBe(false);
    expect(createKeywordRuleSchema.parse({ ...base, scope: 'global', keyword: 'act ' }).keyword).toBe('act ');
  });

  it('does not let a bank add "require" rules or name a tenant', () => {
    expect(createTenantKeywordRuleSchema.safeParse({ kind: 'require', keyword: 'x' }).success).toBe(false);
    expect(createTenantKeywordRuleSchema.safeParse({ kind: 'noise', keyword: 'x', tenantId: 'y' }).success).toBe(false);
    expect(createTenantKeywordRuleSchema.parse({ kind: 'noise', keyword: 'X' })).toMatchObject({ effect: 'add', match: 'contains', keyword: 'x' });
  });
});
