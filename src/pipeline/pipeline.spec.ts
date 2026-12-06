import { resetAppConfig } from '../config/app.config';
import { REGULATORS } from '../config/regulators.config';
import { EmailBuilderService } from '../monitor/email-builder.service';
import { MonitorItem } from '../monitor/item.types';
import { BriefingEmailBuilder, effectiveBranding, PLATFORM_BRANDING } from './briefing-email.builder';
import { BriefingChannel, BriefingSender, OutgoingBriefing } from './briefing-sender';
import { decide, isReviewMode, routeRecipients } from './decisions';

describe('decide (Phase 5, D2)', () => {
  it('sends a relevant publication when the bank has no rules', () => {
    expect(decide('relevant', null)).toEqual({ include: true, reason: null });
  });

  it("drops a relevant publication the bank's own rules exclude", () => {
    expect(decide('relevant', { decision: 'drop', rule: 'noise' })).toEqual({
      include: false,
      decision: 'tenant_excluded',
      reason: 'tenant noise',
    });
  });

  it.each(['noise', 'irrelevant'] as const)('rescues a %s publication with a bank instrument keyword', (status) => {
    expect(decide(status, { decision: 'keep', rule: 'instrument' })).toMatchObject({ include: true });
  });

  it.each(['hard_excluded', 'not_required', 'aged_out', 'year_filtered'] as const)(
    'never lets a bank rescue a %s publication',
    (status) => {
      expect(decide(status, { decision: 'keep', rule: 'instrument' })).toMatchObject({ include: false, decision: 'not_relevant' });
    },
  );

  it('keeps a platform-relevant item the bank rules leave ambiguous (AI decided it)', () => {
    expect(decide('relevant', { decision: 'ambiguous', rule: 'none' })).toMatchObject({ include: true });
  });
});

describe('routeRecipients (Phase 5, D4) and bounces (Phase 11)', () => {
  const r = (email: string, type: 'to' | 'cc' | 'review', invalid = false) => ({ email, type, invalidAt: invalid ? new Date() : null });

  it('sends to to/cc, never cc-ing a to address twice, ignoring review recipients', () => {
    expect(routeRecipients([r('a@x.t', 'to'), r('A@x.t', 'cc'), r('b@x.t', 'cc'), r('rev@x.t', 'review')], false)).toEqual({
      to: ['a@x.t'],
      cc: ['b@x.t'],
    });
  });

  it('sends a review batch to the review recipients only', () => {
    expect(routeRecipients([r('a@x.t', 'to'), r('rev@x.t', 'review')], true)).toEqual({ to: ['rev@x.t'], cc: [] });
  });

  it('falls back to to/cc for a review batch when nobody is named for review', () => {
    expect(routeRecipients([r('a@x.t', 'to'), r('b@x.t', 'cc')], true)).toEqual({ to: ['a@x.t'], cc: ['b@x.t'] });
  });

  it('skips recipients marked invalid by a bounce', () => {
    expect(routeRecipients([r('gone@x.t', 'to', true), r('ok@x.t', 'to')], false).to).toEqual(['ok@x.t']);
  });

  it('applies the bulk safeguard per run or per subscription batch (D3)', () => {
    expect(isReviewMode(true, 1, 5)).toBe(true);
    expect(isReviewMode(false, 6, 5)).toBe(true);
    expect(isReviewMode(false, 5, 5)).toBe(false);
  });
});

describe('BriefingEmailBuilder (Phase 6 branding)', () => {
  const builder = new BriefingEmailBuilder(new EmailBuilderService());
  const reg = REGULATORS.ghana;
  const item: MonitorItem = {
    id: 'x',
    title: 'Notice on <Capital> Requirements',
    link: 'https://www.bog.gov.gh/notice/x',
    date: null,
    dateStr: '',
    categories: [],
    ai: { summary: 'S', learning_points: ['L1'], call_to_action: [] },
  };

  it('fills missing branding with neutral platform defaults, never another bank', () => {
    const b = effectiveBranding('Bank B', null);
    expect(b).toMatchObject({ displayName: 'Bank B', primaryColor: PLATFORM_BRANDING.primaryColor, logoUrl: null, subjectPrefix: null });
  });

  it('rejects unsafe branding values', () => {
    const b = effectiveBranding('Bank B', {
      displayName: null,
      logoUrl: 'http://evil.test/x.png',
      primaryColor: 'red;background:url(x)',
      secondaryColor: null,
      footerText: null,
      subjectPrefix: null,
    });
    expect(b.logoUrl).toBeNull();
    expect(b.primaryColor).toBe(PLATFORM_BRANDING.primaryColor);
  });

  it('renders two banks differently for the same publication, with no Access Bank wording', () => {
    const a = effectiveBranding('Bank A', {
      displayName: 'Bank A Group',
      logoUrl: 'https://cdn.test/a.png',
      primaryColor: '#AA0000',
      secondaryColor: '#FFEEEE',
      footerText: 'Bank A compliance',
      subjectPrefix: '[A-Reg]',
    });
    const b = effectiveBranding('Bank B', null);
    const htmlA = builder.html([item], reg, a, { entityName: 'Bank A Ghana Ltd' }, false);
    const htmlB = builder.html([item], reg, b, { entityName: null }, false);

    expect(htmlA).toContain('#AA0000');
    expect(htmlA).toContain('https://cdn.test/a.png');
    expect(htmlA).toContain('Bank A compliance');
    expect(htmlA).toContain('relevant to Bank A Ghana Ltd');
    expect(htmlB).toContain(PLATFORM_BRANDING.primaryColor);
    expect(htmlB).not.toContain('Bank A');
    for (const html of [htmlA, htmlB]) {
      expect(html).not.toMatch(/Access Bank|Internal Audit|EF7D00|James Orji/i);
      expect(html).toContain('Notice on &lt;Capital&gt; Requirements');
    }
    expect(builder.subject([item], reg, a, { entityName: null }, false)).toBe('[A-Reg] BoG: Notice on <Capital> Requirements');
    expect(builder.subject([item, item], reg, b, { entityName: 'X Ltd' }, true)).toBe('[REVIEW REQUIRED] BoG: 2 new publications for X Ltd');
  });

  it('puts the review banner on a held batch', () => {
    expect(builder.html([item], reg, effectiveBranding('B', null), { entityName: null }, true)).toContain('REVIEW REQUIRED');
  });
});

describe('BriefingSender TEST_MODE (Phase 5, D11)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
    resetAppConfig();
  });

  const channel = () => {
    const sent: OutgoingBriefing[] = [];
    const c: BriefingChannel = { name: 'brevo', send: async (m) => void sent.push(m) };
    return { c, sent };
  };
  const msg: OutgoingBriefing = { to: ['real@bank.test'], cc: ['cc@bank.test'], subject: 'S', html: '<p>x</p>' };

  it('sends to the real recipients normally', async () => {
    process.env.TEST_MODE = 'false';
    resetAppConfig();
    const { c, sent } = channel();
    await new BriefingSender(c).send(msg);
    expect(sent[0]).toMatchObject({ to: ['real@bank.test'], cc: ['cc@bank.test'] });
  });

  it('redirects everything to TEST_RECIPIENT in test mode', async () => {
    process.env.TEST_MODE = 'true';
    process.env.TEST_RECIPIENT = 'Tester@Platform.test';
    resetAppConfig();
    const { c, sent } = channel();
    const actual = await new BriefingSender(c).send(msg);
    expect(actual).toEqual({ to: ['tester@platform.test'], cc: [] });
    expect(sent[0].subject).toBe('[TEST to: real@bank.test] S');
  });

  it('refuses to send in test mode without TEST_RECIPIENT', async () => {
    process.env.TEST_MODE = 'true';
    delete process.env.TEST_RECIPIENT;
    resetAppConfig();
    const { c, sent } = channel();
    await expect(new BriefingSender(c).send(msg)).rejects.toThrow('TEST_RECIPIENT');
    expect(sent).toHaveLength(0);
  });
});
