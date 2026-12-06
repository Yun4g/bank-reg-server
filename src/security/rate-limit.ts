import { ExecutionContext, Injectable } from '@nestjs/common';
import { Throttle, ThrottlerGuard, ThrottlerModuleOptions } from '@nestjs/throttler';
import { API_TOKEN_HEADER, tokensMatch } from './api-token.guard';

/** Header the web app sets to the end user's IP, so limits apply per person, not per web server. */
export const CLIENT_IP_HEADER = 'x-client-ip';

const perMinute = (name: string, fallback: number) => () => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Phase 12: every route, per client, per minute (RATE_LIMIT_PER_MINUTE, default 300). */
export const throttlerOptions: ThrottlerModuleOptions = {
  throttlers: [{ name: 'default', ttl: 60_000, limit: perMinute('RATE_LIMIT_PER_MINUTE', 300) }],
};

/** Sign-in and invitation endpoints: AUTH_RATE_LIMIT_PER_MINUTE per client, default 10. */
export const AuthRateLimit = () => Throttle({ default: { ttl: 60_000, limit: perMinute('AUTH_RATE_LIMIT_PER_MINUTE', 10) } });
/** "Run now": RUN_RATE_LIMIT_PER_MINUTE per client, default 6 (tenants are also limited per bank). */
export const RunRateLimit = () => Throttle({ default: { ttl: 60_000, limit: perMinute('RUN_RATE_LIMIT_PER_MINUTE', 6) } });

/**
 * Keys limits on the end user's IP. Requests from the web app all come from one
 * server, so the web app passes the user's IP in x-client-ip; that header is only
 * trusted on requests that also carry the valid API token, so nobody else can use
 * it to dodge the limit. Everyone else is keyed on the connection IP.
 */
@Injectable()
export class ClientThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown> & { ip?: string; socket?: { remoteAddress?: string } }): Promise<string> {
    const headers = (req.headers ?? {}) as Record<string, string | string[] | undefined>;
    const forwarded = headers[CLIENT_IP_HEADER];
    const token = headers[API_TOKEN_HEADER];
    if (typeof forwarded === 'string' && forwarded && typeof token === 'string' && tokensMatch(token, process.env.MONITOR_API_TOKEN ?? '')) {
      return `client:${forwarded.split(',')[0].trim()}`;
    }
    return `ip:${req.ip ?? req.socket?.remoteAddress ?? 'unknown'}`;
  }

  protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
    return process.env.RATE_LIMIT_DISABLED === 'true' || super.shouldSkip(context);
  }
}
