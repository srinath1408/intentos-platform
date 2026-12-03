import { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedError, ValidationError } from '../src/config/env.js';
import { getAuthContext, requireIntentOsAuth } from '../src/middleware/auth.js';

const SERVICE_TOKEN = 'test-intentos-service-token';
const SAMPLE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoxfQ.signature123';

function createMockRequest(headers: Record<string, string | undefined>): Request {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    header(name: string): string | undefined {
      return normalized[name.toLowerCase()];
    },
  } as unknown as Request;
}

function createMockResponse(): Response {
  return { locals: {} } as unknown as Response;
}

function runMiddleware(headers: Record<string, string | undefined>, expectedToken = SERVICE_TOKEN) {
  const middleware = requireIntentOsAuth(expectedToken);
  const req = createMockRequest(headers);
  const res = createMockResponse();
  const next = vi.fn() as unknown as NextFunction;
  middleware(req, res, next);
  return { res, next: next as unknown as ReturnType<typeof vi.fn> };
}

describe('requireIntentOsAuth', () => {
  it('1. accepts a valid service-token request and sets service auth context', () => {
    const { res, next } = runMiddleware({
      'X-IntentOS-Auth-Mode': 'service',
      Authorization: `Bearer ${SERVICE_TOKEN}`,
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
    expect(getAuthContext(res)).toEqual({ mode: 'service' });
  });

  it('2. rejects an invalid service token with UnauthorizedError (401)', () => {
    const { res, next } = runMiddleware({
      'X-IntentOS-Auth-Mode': 'service',
      Authorization: 'Bearer wrong-service-token',
    });

    const err = next.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(UnauthorizedError);
    expect((err as UnauthorizedError).statusCode).toBe(401);
    expect(getAuthContext(res)).toBeUndefined();
  });

  it('3. accepts a validly structured user-JWT candidate with store ID and marks jwtVerified false', () => {
    const { res, next } = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: `Bearer ${SAMPLE_JWT}`,
      'X-Spree-Store-Id': 'store_UkLWZg9DAJ',
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
    expect(getAuthContext(res)).toEqual({
      mode: 'user_jwt',
      userJwt: SAMPLE_JWT,
      storeId: 'store_UkLWZg9DAJ',
      jwtVerified: false,
    });
  });

  it('4. rejects missing Authorization header with UnauthorizedError (401)', () => {
    const { res, next } = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      'X-Spree-Store-Id': 'store_UkLWZg9DAJ',
    });

    const err = next.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(UnauthorizedError);
    expect((err as UnauthorizedError).statusCode).toBe(401);
    expect(getAuthContext(res)).toBeUndefined();
  });

  it('5. rejects malformed bearer tokens in both user_jwt and service modes', () => {
    const nonBearer = runMiddleware({
      'X-IntentOS-Auth-Mode': 'service',
      Authorization: `Basic ${SERVICE_TOKEN}`,
    });
    expect(nonBearer.next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);

    const emptyBearer = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: 'Bearer   ',
      'X-Spree-Store-Id': 'store_UkLWZg9DAJ',
    });
    expect(emptyBearer.next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);

    const twoSegmentJwt = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: 'Bearer header.payload',
      'X-Spree-Store-Id': 'store_UkLWZg9DAJ',
    });
    expect(twoSegmentJwt.next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);
  });

  it('6. rejects missing or empty X-Spree-Store-Id in user_jwt mode with ValidationError (400)', () => {
    const missingStore = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: `Bearer ${SAMPLE_JWT}`,
    });
    const missingErr = missingStore.next.mock.calls[0]?.[0];
    expect(missingErr).toBeInstanceOf(ValidationError);
    expect((missingErr as ValidationError).statusCode).toBe(400);

    const emptyStore = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: `Bearer ${SAMPLE_JWT}`,
      'X-Spree-Store-Id': '   ',
    });
    const emptyErr = emptyStore.next.mock.calls[0]?.[0];
    expect(emptyErr).toBeInstanceOf(ValidationError);
    expect((emptyErr as ValidationError).statusCode).toBe(400);
  });

  it('7. rejects missing or unsupported X-IntentOS-Auth-Mode with ValidationError (400)', () => {
    const missingMode = runMiddleware({
      Authorization: `Bearer ${SERVICE_TOKEN}`,
    });
    const missingErr = missingMode.next.mock.calls[0]?.[0];
    expect(missingErr).toBeInstanceOf(ValidationError);
    expect((missingErr as ValidationError).statusCode).toBe(400);

    const unsupportedMode = runMiddleware({
      'X-IntentOS-Auth-Mode': 'api_key',
      Authorization: `Bearer ${SERVICE_TOKEN}`,
    });
    const unsupportedErr = unsupportedMode.next.mock.calls[0]?.[0];
    expect(unsupportedErr).toBeInstanceOf(ValidationError);
    expect((unsupportedErr as ValidationError).statusCode).toBe(400);
  });

  it('8. rejects the service token when presented in user_jwt mode without switching modes', () => {
    const dotShapedServiceToken = 'svc.part.one';
    const { res, next } = runMiddleware(
      {
        'X-IntentOS-Auth-Mode': 'user_jwt',
        Authorization: `Bearer ${dotShapedServiceToken}`,
        'X-Spree-Store-Id': 'store_UkLWZg9DAJ',
      },
      dotShapedServiceToken
    );

    const err = next.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(UnauthorizedError);
    expect((err as UnauthorizedError).statusCode).toBe(401);
    expect(getAuthContext(res)).toBeUndefined();
  });

  it('9. rejects an arbitrary token (including a JWT) in service mode with UnauthorizedError (401)', () => {
    const { res, next } = runMiddleware({
      'X-IntentOS-Auth-Mode': 'service',
      Authorization: `Bearer ${SAMPLE_JWT}`,
    });

    const err = next.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(UnauthorizedError);
    expect((err as UnauthorizedError).statusCode).toBe(401);
    expect(getAuthContext(res)).toBeUndefined();
  });

  it('10. does not fall back to service mode when user_jwt validation fails', () => {
    const { res, next } = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: 'Bearer not-a-jwt',
      'X-Spree-Store-Id': 'store_UkLWZg9DAJ',
    });

    expect(next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);
    expect(getAuthContext(res)).toBeUndefined();
  });

  it('11. rejects comma-separated duplicate store IDs with ValidationError (400)', () => {
    const { res, next } = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: `Bearer ${SAMPLE_JWT}`,
      'X-Spree-Store-Id': 'store_UkLWZg9DAJ, store_Other123',
    });

    const err = next.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).statusCode).toBe(400);
    expect(getAuthContext(res)).toBeUndefined();
  });

  it('12. rejects store IDs containing internal whitespace or control characters with ValidationError (400)', () => {
    const internalSpace = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: `Bearer ${SAMPLE_JWT}`,
      'X-Spree-Store-Id': 'store_1 store_2',
    });
    expect(internalSpace.next.mock.calls[0]?.[0]).toBeInstanceOf(ValidationError);
    expect((internalSpace.next.mock.calls[0]?.[0] as ValidationError).statusCode).toBe(400);

    const controlChar = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: `Bearer ${SAMPLE_JWT}`,
      'X-Spree-Store-Id': 'store_UkLWZg9DAJ\u0000',
    });
    expect(controlChar.next.mock.calls[0]?.[0]).toBeInstanceOf(ValidationError);
    expect((controlChar.next.mock.calls[0]?.[0] as ValidationError).statusCode).toBe(400);
  });

  it('13. rejects malformed Authorization header spacing with UnauthorizedError (401)', () => {
    const doubleSpace = runMiddleware({
      'X-IntentOS-Auth-Mode': 'service',
      Authorization: `Bearer  ${SERVICE_TOKEN}`,
    });
    expect(doubleSpace.next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);

    const trailingSpace = runMiddleware({
      'X-IntentOS-Auth-Mode': 'service',
      Authorization: `Bearer ${SERVICE_TOKEN} `,
    });
    expect(trailingSpace.next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);

    const tabAfterBearer = runMiddleware({
      'X-IntentOS-Auth-Mode': 'user_jwt',
      Authorization: `Bearer\t${SAMPLE_JWT}`,
      'X-Spree-Store-Id': 'store_UkLWZg9DAJ',
    });
    expect(tabAfterBearer.next.mock.calls[0]?.[0]).toBeInstanceOf(UnauthorizedError);
  });
});
