
export interface AuthConfig {
  platformAdmins: string[];
  webAppUrl: string;
  linkTtlMs: number;
  sessionTtlMs: number;
  invitationTtlMs: number;
   magicLinkTtlMs: number;
  jwtSecret: string;
  /** Secure flag on the session cookie. Turn off only for plain-http local development. */
  cookieSecure: boolean;
  /** Optional Domain on the session cookie, e.g. ".example.com" to share it with a subdomain. */
  cookieDomain: string;
  maxLinksPer15Min: number;
}

export function authConfig(): AuthConfig {
  const env = process.env;
  const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    platformAdmins: (env.PLATFORM_ADMIN_EMAILS ?? '')
      .split(/[,;]/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
    webAppUrl: (env.WEB_APP_URL || 'http://localhost:3001').replace(/\/+$/, ''),
    linkTtlMs: num(env.MAGIC_LINK_TTL_MINUTES, 15) * 60_000,
    sessionTtlMs: num(env.SESSION_TTL_HOURS, 8) * 3_600_000,
    invitationTtlMs: num(env.INVITATION_TTL_HOURS, 48) * 3_600_000,
     magicLinkTtlMs: num(env.MAGIC_LINK_TTL_MINUTES, 15) * 60_000,
    jwtSecret: (env.JWT_SECRET ?? '').length >= 32 ? (env.JWT_SECRET as string) : '',
    cookieSecure: (env.SESSION_COOKIE_SECURE ?? 'true').toLowerCase() !== 'false',
    cookieDomain: (env.SESSION_COOKIE_DOMAIN ?? '').trim(),
    maxLinksPer15Min: 5,
  };
}
