import type { CookieOptions, Request, Response } from 'express';
import { authConfig } from './auth.config';


export const SESSION_COOKIE = 'rm_session';

function options(): CookieOptions {
  const cfg = authConfig();
  return {
    httpOnly: true,
    secure: cfg.cookieSecure,
  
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
