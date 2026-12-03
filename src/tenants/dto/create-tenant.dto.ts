import { z } from 'zod';
import { email } from '../../common/validation';


export const createTenantSchema = z.strictObject({
  
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(60)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lower-case letters, digits and single hyphens'),
  adminEmail: email,

  adminDisplayName: z.string().trim().min(1).max(120).optional(),
});

export type CreateTenantDto = z.infer<typeof createTenantSchema>;
