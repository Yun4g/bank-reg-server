import { z } from 'zod';
import { guid } from '../common/validation';
import { KEYWORD_KINDS } from './keyword-resolver';

export const regulatorKeyParam = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'not a regulator key');


const keyword = z
  .string()
  .max(100)
  .refine((k) => k.trim().length > 0, 'must not be empty')
  .refine((k) => k === k.trimStart(), 'must not start with a space')
  .transform((k) => k.toLowerCase());

const note = z.string().trim().min(1).max(500);
const match = z.enum(['contains', 'word']);
const effect = z.enum(['add', 'suppress']);


export const createKeywordRuleSchema = z
  .strictObject({
    scope: z.enum(['global', 'regulator', 'tenant']),
    regulatorKey: regulatorKeyParam.optional(),
    tenantId: guid.optional(),
    kind: z.enum(KEYWORD_KINDS),
    effect: effect.default('add'),
    keyword,
    match: match.default('contains'),
    note: note.optional(),
  })
  .superRefine((r, ctx) => {
    if (r.scope === 'global' && (r.regulatorKey || r.tenantId)) {
      ctx.addIssue({ code: 'custom', path: ['scope'], message: 'a global rule has no regulatorKey or tenantId' });
    }
    if (r.scope === 'regulator' && (!r.regulatorKey || r.tenantId)) {
      ctx.addIssue({ code: 'custom', path: ['regulatorKey'], message: 'a regulator rule needs regulatorKey and no tenantId' });
    }
    if (r.scope === 'tenant' && !r.tenantId) {
      ctx.addIssue({ code: 'custom', path: ['tenantId'], message: 'a tenant rule needs tenantId' });
    }
  });
export type CreateKeywordRuleDto = z.infer<typeof createKeywordRuleSchema>;

/** PATCH /admin/keyword-rules/:id. Keyword, kind and scope never change: delete and recreate. */
export const updateKeywordRuleSchema = z
  .strictObject({
    active: z.boolean().optional(),
    match: match.optional(),
    note: note.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');
export type UpdateKeywordRuleDto = z.infer<typeof updateKeywordRuleSchema>;

/** GET /admin/keyword-rules filters. */
export const listKeywordRulesQuery = z.object({
  scope: z.enum(['global', 'regulator', 'tenant']).optional(),
  regulatorKey: regulatorKeyParam.optional(),
  tenantId: guid.optional(),
  kind: z.enum(KEYWORD_KINDS).optional(),
});
export type ListKeywordRulesQuery = z.infer<typeof listKeywordRulesQuery>;

/**
 * POST /me/keyword-rules (bank admin). A bank can add or switch off
 * exclusions, noise and instrument keywords, for every regulator it watches
 * or for one (regulatorKey). It cannot add "require" rules, which would
 * silently hide everything else. Takes effect when classification becomes
 * per-subscription (Phase 5).
 */
export const createTenantKeywordRuleSchema = z.strictObject({
  kind: z.enum(['hard_exclude', 'noise', 'instrument']),
  effect: effect.default('add'),
  keyword,
  match: match.default('contains'),
  regulatorKey: regulatorKeyParam.optional(),
  note: note.optional(),
});
export type CreateTenantKeywordRuleDto = z.infer<typeof createTenantKeywordRuleSchema>;

export interface KeywordRuleView {
  id: string;
  scope: 'global' | 'regulator' | 'tenant';
  regulatorKey: string | null;
  tenantId: string | null;
  kind: (typeof KEYWORD_KINDS)[number];
  effect: 'add' | 'suppress';
  keyword: string;
  match: 'contains' | 'word';
  note: string | null;
  active: boolean;
  createdBy: string;
  createdAt: string;
}
