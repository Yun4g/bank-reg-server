import { randomBytes } from 'crypto';

/** 128 random bits, URL-safe: the `jti` of a magic-link JWT. */
export const newJti = () => randomBytes(16).toString('base64url');
