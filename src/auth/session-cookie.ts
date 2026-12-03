import type { CookieOptions, Request, Response } from 'express';
import { authConfig } from './auth.config';

/**
 * The session JWT travels only in this HttpOnly cookie: page scripts cannot
 * read it, and it is never returned in a response body.
 */
export const SESSION_COOKIE = 'rm_session';

function options(): CookieOptions {
  const cfg = authConfig();
  return {
    httpOnly: true,
    secure: cfg.cookieSecure,
    // Lax: sent on top-level navigation, not on cross-site POST/PATCH/DELETE.
    sameSite: 'lax',
    path: '/',
    ...(cfg.cookieDomain ? { domain: cfg.cookieDomain } : {}),
  };
}

export function setSessionCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(SESSION_COOKIE, token, { ...options(), expires: expiresAt });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, options());
}

/** The session JWT from the request's Cookie header, or '' (no cookie-parser needed). */
export function readSessionCookie(req: Request): string {
  const header = req.headers.cookie;
  if (!header) return '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== SESSION_COOKIE) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return '';
    }
  }
  return '';
}
