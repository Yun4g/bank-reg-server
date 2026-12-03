import { z } from 'zod';

/** An invitation JWT (header.payload.signature). */
const token = z.string().trim().min(20).max(2000);

/** POST /auth/invitations/preview: look at an invitation without using it. */
export const previewInvitationSchema = z.strictObject({ token });

/**
 * POST /auth/invitations/accept: use the invitation, activate the invited user
 * and sign them in. Opening the invitation link does not do this; the web app
 * calls it only when the person confirms.
 */
export const acceptInvitationSchema = z.strictObject({
  token,
  /** The invited person's own name, if they want to set it now. */
  displayName: z.string().trim().min(1).max(120).optional(),
});

export type PreviewInvitationDto = z.infer<typeof previewInvitationSchema>;
export type AcceptInvitationDto = z.infer<typeof acceptInvitationSchema>;

/** What the onboarding page shows before the person accepts. */
export interface InvitationPreview {
  email: string;
  role: 'admin' | 'viewer';
  tenant: { name: string; slug: string };
  expiresAt: string;
}
