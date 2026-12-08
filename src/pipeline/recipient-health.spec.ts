import { BrevoWebhookController, RecipientHealthService, secretMatches } from './recipient-health';

function fakeDb(recipients: Array<{ id: string; email: string; tenantId: string; invalidAt: Date | null }>) {
  const audit: Array<{ action: string; tenantId: string | null }> = [];
  return {
    audit,
    recipients,
    db: {
      subscriptionRecipient: {
        findMany: jest.fn(async ({ where }: { where: { email: string } }) =>
          recipients
            .filter((r) => r.email === where.email && r.invalidAt === null)
            .map((r) => ({ id: r.id, subscription: { tenantId: r.tenantId, regulatorKey: 'ghana', entityName: `${r.tenantId} Ghana` } })),
        ),
        updateMany: jest.fn(async ({ where, data }: { where: { id: { in: string[] } }; data: { invalidAt: Date } }) => {
          for (const r of recipients) if (where.id.in.includes(r.id)) r.invalidAt = data.invalidAt;
        }),
      },
      auditLog: { create: jest.fn(async ({ data }: { data: { action: string; tenantId: string | null } }) => void audit.push(data)) },
      tenantUser: {
        findMany: jest.fn(async ({ where }: { where: { tenantId: string } }) => [{ email: `admin@${where.tenantId}.test` }]),
      },
    },
  };
}

describe('Recipient health (Phase 11)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('compares webhook secrets safely', () => {
    expect(secretMatches('s3cret', 's3cret')).toBe(true);
    expect(secretMatches('s3cret', 's3cre')).toBe(false);
    expect(secretMatches('', '')).toBe(false);
    expect(secretMatches('s3cret', undefined)).toBe(false);
  });

  it('marks a hard-bounced address invalid in every bank and tells each bank only about its own', async () => {
    const f = fakeDb([
      { id: '1', email: 'gone@x.test', tenantId: 'bank-a', invalidAt: null },
      { id: '2', email: 'gone@x.test', tenantId: 'bank-b', invalidAt: null },
      { id: '3', email: 'ok@x.test', tenantId: 'bank-a', invalidAt: null },
    ]);
    const mails: Array<{ to: string[] }> = [];
    const svc = new RecipientHealthService(f.db as never, { sendMessage: async (m: { to: string[] }) => void mails.push(m) } as never);
    process.env.BREVO_WEBHOOK_TOKEN = 'hook-secret';
    const ctl = new BrevoWebhookController(svc);

    const res = await ctl.brevo([{ event: 'hard_bounce', email: 'Gone@X.test' }, { event: 'delivered', email: 'ok@x.test' }], 'Bearer hook-secret');
    expect(res).toEqual({ changed: 2, ignored: 1 });
    expect(f.recipients.filter((r) => r.invalidAt).map((r) => r.id)).toEqual(['1', '2']);
    expect(mails.map((m) => m.to)).toEqual([['admin@bank-a.test'], ['admin@bank-b.test']]);

    // A repeat event changes nothing and tells nobody again.
    expect(await ctl.brevo({ event: 'hard_bounce', email: 'gone@x.test' }, 'Bearer hook-secret')).toEqual({ changed: 0, ignored: 0 });
    expect(mails).toHaveLength(2);
  });

  it('ignores soft bounces and refuses a wrong or missing secret', async () => {
    const f = fakeDb([{ id: '1', email: 'a@x.test', tenantId: 't', invalidAt: null }]);
    const ctl = new BrevoWebhookController(new RecipientHealthService(f.db as never));
    process.env.BREVO_WEBHOOK_TOKEN = 'hook-secret';
    expect(await ctl.brevo({ event: 'soft_bounce', email: 'a@x.test' }, 'Bearer hook-secret')).toEqual({ changed: 0, ignored: 1 });
    await expect(ctl.brevo({ event: 'hard_bounce', email: 'a@x.test' }, 'Bearer wrong')).rejects.toThrow();
    delete process.env.BREVO_WEBHOOK_TOKEN;
    await expect(ctl.brevo({ event: 'hard_bounce', email: 'a@x.test' }, 'Bearer hook-secret')).rejects.toThrow('not configured');
    expect(f.recipients[0].invalidAt).toBeNull();
  });
});
