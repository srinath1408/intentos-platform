import { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SpreeApiError, UnauthorizedError } from '../src/config/env.js';
import { createErrorHandler, SanitizedServerErrorLog } from '../src/middleware/error-handler.js';

function createMockReqRes(overrides?: {
  method?: string;
  baseUrl?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: unknown;
  requestStartMs?: number;
}) {
  const req = {
    method: overrides?.method ?? 'POST',
    baseUrl: overrides?.baseUrl ?? '/api/intent-os',
    path: overrides?.path ?? '/query',
    headers: overrides?.headers ?? {
      authorization: 'Bearer secret.jwt.token',
      'x-spree-api-key': 'sk_secret_key',
      cookie: 'session=secret_cookie',
    },
    body: overrides?.body ?? { prompt: 'Show me order R1072.', secretToken: 'tok_123' },
  } as unknown as Request;

  let statusCode = 200;
  let jsonBody: unknown = null;
  const res = {
    locals: overrides?.requestStartMs !== undefined ? { requestStartMs: overrides.requestStartMs } : {},
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return this;
    },
  } as unknown as Response & { getStatus: () => number; getBody: () => unknown };

  return {
    req,
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody,
  };
}

describe('errorHandler sanitized 5xx logging', () => {
  it('logs Spree 502 upstream and network errors with distinct categories', () => {
    const logs: SanitizedServerErrorLog[] = [];
    const handler = createErrorHandler((entry) => logs.push(entry));
    const next = vi.fn();

    const { req: req1, res: res1, getStatus: s1, getBody: b1 } = createMockReqRes({
      requestStartMs: Date.now() - 25,
    });
    handler(new SpreeApiError(502, 'Spree Admin API request failed (HTTP 502)'), req1, res1, next);
    expect(s1()).toBe(502);
    expect(b1()).toEqual({
      error: { code: 'spree_api_error', message: 'Spree Admin API request failed (HTTP 502)' },
    });

    const { req: req2, res: res2 } = createMockReqRes({ requestStartMs: Date.now() - 10 });
    handler(new SpreeApiError(502, 'Unable to reach Spree Admin API'), req2, res2, next);

    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({
      level: 'error',
      event: 'intentos_server_error',
      status_code: 502,
      code: 'spree_api_error',
      category: 'spree_upstream_error',
      method: 'POST',
      path: '/api/intent-os/query',
    });
    expect(typeof logs[0]?.duration_ms).toBe('number');
    expect(logs[1]?.category).toBe('spree_upstream_network_error');
  });

  it('logs Spree 504 timeout distinctly from 502', () => {
    const logs: SanitizedServerErrorLog[] = [];
    const handler = createErrorHandler((entry) => logs.push(entry));
    const { req, res, getStatus, getBody } = createMockReqRes({ requestStartMs: Date.now() - 10000 });

    handler(new SpreeApiError(504, 'Spree Admin API request timed out after 10000ms'), req, res, vi.fn());

    expect(getStatus()).toBe(504);
    expect(getBody()).toEqual({
      error: { code: 'spree_api_error', message: 'Spree Admin API request timed out after 10000ms' },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      status_code: 504,
      code: 'spree_api_error',
      category: 'spree_upstream_timeout',
      method: 'POST',
      path: '/api/intent-os/query',
    });
  });

  it('logs unexpected internal errors safely without exposing raw error message or stack', () => {
    const logs: SanitizedServerErrorLog[] = [];
    const handler = createErrorHandler((entry) => logs.push(entry));
    const { req, res, getStatus, getBody } = createMockReqRes();

    handler(new Error('postgres://user:secret_pass@db:5432/prod failed'), req, res, vi.fn());

    expect(getStatus()).toBe(500);
    expect(getBody()).toEqual({
      error: { code: 'internal_error', message: 'Unexpected internal error' },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      status_code: 500,
      code: 'internal_error',
      category: 'internal_error',
      message: 'Unexpected internal error',
    });
    expect(JSON.stringify(logs[0])).not.toContain('secret_pass');
  });

  it('never includes authorization headers, JWTs, API keys, cookies, or request body secrets in logs', () => {
    const logs: SanitizedServerErrorLog[] = [];
    const handler = createErrorHandler((entry) => logs.push(entry));
    const { req, res } = createMockReqRes({
      headers: {
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
        'x-spree-api-key': 'spree_api_key_secret_xyz',
        cookie: 'refresh_token=super_secret_cookie',
      },
      body: { prompt: 'Find orders', secretToken: 'intentos_secret_token' },
    });

    handler(new SpreeApiError(502, 'Unable to reach Spree Admin API'), req, res, vi.fn());

    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(serialized).not.toContain('spree_api_key_secret_xyz');
    expect(serialized).not.toContain('super_secret_cookie');
    expect(serialized).not.toContain('intentos_secret_token');
  });

  it('preserves 4xx response behavior without logging 4xx errors as 5xx server errors', () => {
    const logs: SanitizedServerErrorLog[] = [];
    const handler = createErrorHandler((entry) => logs.push(entry));

    const { req: req1, res: res1, getStatus: s1, getBody: b1 } = createMockReqRes();
    const zodResult = z.object({ prompt: z.string().min(1) }).safeParse({ prompt: '' });
    if (zodResult.success) throw new Error('Expected zod failure');
    handler(zodResult.error, req1, res1, vi.fn());
    expect(s1()).toBe(400);
    expect(b1()).toMatchObject({ error: { code: 'validation_error' } });

    const { req: req2, res: res2, getStatus: s2, getBody: b2 } = createMockReqRes();
    handler(new UnauthorizedError('Authentication required'), req2, res2, vi.fn());
    expect(s2()).toBe(401);
    expect(b2()).toEqual({ error: { code: 'unauthorized', message: 'Authentication required' } });

    expect(logs).toHaveLength(0);
  });
});
