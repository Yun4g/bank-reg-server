import { Controller, Get, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ApiTokenGuard, Public, tokensMatch } from './api-token.guard';

@Controller()
class ProbeController {
  @Public()
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  @Get('secret')
  secret() {
    return { ok: true };
  }
}

describe('tokensMatch', () => {
  it('accepts the exact token', () => {
    expect(tokensMatch('abc123', 'abc123')).toBe(true);
  });

  it('rejects a different token, including prefixes and different lengths', () => {
    expect(tokensMatch('abc124', 'abc123')).toBe(false);
    expect(tokensMatch('abc', 'abc123')).toBe(false);
    expect(tokensMatch('abc1234', 'abc123')).toBe(false);
    expect(tokensMatch('', 'abc123')).toBe(false);
  });

  it('never matches when no token is configured', () => {
    expect(tokensMatch('', '')).toBe(false);
    expect(tokensMatch('anything', '')).toBe(false);
  });
});

describe('ApiTokenGuard', () => {
  let app: INestApplication;
  const original = process.env.MONITOR_API_TOKEN;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [{ provide: APP_GUARD, useClass: ApiTokenGuard }],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    process.env.MONITOR_API_TOKEN = original;
    await app.close();
  });

  beforeEach(() => {
    process.env.MONITOR_API_TOKEN = 'test-token-0123456789abcdef0123456789';
  });

  it('lets GET /health through without a token', async () => {
    await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' });
  });

  it('refuses a protected route without a token', async () => {
    await request(app.getHttpServer()).get('/secret').expect(401);
  });

  it('refuses a protected route with a wrong token', async () => {
    await request(app.getHttpServer()).get('/secret').set('x-api-token', 'nope').expect(401);
  });

  it('allows a protected route with the right token', async () => {
    await request(app.getHttpServer())
      .get('/secret')
      .set('x-api-token', 'test-token-0123456789abcdef0123456789')
      .expect(200, { ok: true });
  });

  it('fails closed when MONITOR_API_TOKEN is empty', async () => {
    process.env.MONITOR_API_TOKEN = '';
    await request(app.getHttpServer()).get('/secret').set('x-api-token', '').expect(401);
  });
});
