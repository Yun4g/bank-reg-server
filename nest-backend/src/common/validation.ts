import { BadRequestException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { REGULATORS } from '../config/regulators.config';

/** Parse with zod; any failure becomes a 400 listing the problems. */
export function parseOr400<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new BadRequestException(
      r.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '),
    );
  }
  return r.data;
}

/** Lower-cases a regulator key and 404s if it is not configured. */
export function regulatorOr404(raw: string): string {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(REGULATORS, key)) {
    throw new NotFoundException(
      `Unknown regulator '${key}'. Available: ${Object.keys(REGULATORS).sort().join(', ')}`,
    );
  }
  return key;
}

/** A GUID in any version (Entra tenant IDs and run IDs). */
export const guid = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be a GUID')
  .transform((s) => s.toLowerCase());

export const email = z
  .string()
  .trim()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address')
  .transform((s) => s.toLowerCase());
