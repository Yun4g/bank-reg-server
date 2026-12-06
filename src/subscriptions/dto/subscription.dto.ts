import { z } from 'zod';
import { email, guid } from '../../common/validation';
import type { DirectoryEntry } from '../../regulators/directory/directory.types';


export const MAX_RECIPIENTS = 50;


export const regulatorKeyParam = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'not a regulator key');


export const recipientIdParam = guid;

const entityName = z.string().trim().min(2).max(200);

const briefingLanguage = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2}$/, 'use a two-letter ISO 639-1 language code');

const audience = z.string().trim().min(1).max(120);

/** 'review' receives bulk (review-mode) batches instead of the to/cc list (Phase 5, D4). */
export const RECIPIENT_TYPES = ['to', 'cc', 'review'] as const;
export type RecipientTypeDto = (typeof RECIPIENT_TYPES)[number];

const recipientLabel = z.string().trim().min(1).max(60);


export const recipientInputSchema = z.strictObject({
  email,
  type: z.enum(RECIPIENT_TYPES).default('to'),
  label: recipientLabel.nullable().optional(),
});
export type RecipientInputDto = z.infer<typeof recipientInputSchema>;

const recipientList = z
  .array(recipientInputSchema)
  .max(MAX_RECIPIENTS, `at most ${MAX_RECIPIENTS} recipients`)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((r, i) => {
      if (seen.has(r.email)) {
        ctx.addIssue({ code: 'custom', path: [i, 'email'], message: `${r.email} is listed twice` });
      }
      seen.add(r.email);
    });
  });

const hasPrimary = (list: RecipientInputDto[]) => list.some((r) => r.type === 'to');
const NEED_PRIMARY = 'at least one recipient must be of type "to"';

export const addRecipientSchema = recipientInputSchema;
export type AddRecipientDto = z.infer<typeof addRecipientSchema>;


export const updateRecipientSchema = z
  .strictObject({
    type: z.enum(RECIPIENT_TYPES).optional(),
    label: recipientLabel.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');
export type UpdateRecipientDto = z.infer<typeof updateRecipientSchema>;


export const replaceRecipientsSchema = z.strictObject({
  recipients: recipientList.refine(hasPrimary, NEED_PRIMARY),
});
export type ReplaceRecipientsDto = z.infer<typeof replaceRecipientsSchema>;


 
export const createSubscriptionSchema = z.strictObject({
  regulatorKey: regulatorKeyParam,

  entityName: entityName.optional(),

  briefingLanguage: briefingLanguage.default('en'),

  audience: audience,

  recipients: recipientList
    .min(1, 'at least one recipient is required')
    .refine(hasPrimary, NEED_PRIMARY),
});



export type CreateSubscriptionDto = z.infer<typeof createSubscriptionSchema>;


export const updateSubscriptionSchema = z
  .strictObject({
    entityName: entityName.nullable().optional(),
    briefingLanguage: briefingLanguage.optional(),
    audience: audience.nullable().optional(),
    active: z.boolean().optional(),
    // Recipients are changed through /me/subscriptions/:key/recipients, not here.
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');
export type UpdateSubscriptionDto = z.infer<typeof updateSubscriptionSchema>;


export interface SubscriptionRecipientView {
  id: string;
  email: string;
  type: RecipientTypeDto;
  label: string | null;
  /** Set when the email service reported a bounce or complaint; skipped at send time. */
  invalidAt: string | null;
  invalidReason: string | null;
  createdAt: string;
}

export type SubscriptionIssue = 'paused' | 'no_primary_recipient' | 'regulator_unavailable';

export interface SubscriptionView {
  regulatorKey: string;
  entityName: string | null;
  briefingLanguage: string;
  audience: string | null;
  effectiveAudience: string | null;
  active: boolean;
  activeFrom: string;
  recipients: SubscriptionRecipientView[];
  receiving: boolean;
  issues: SubscriptionIssue[];
  createdAt: string;
  updatedAt: string;
  regulator: DirectoryEntry;
}
