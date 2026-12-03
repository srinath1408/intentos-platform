import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { UnauthorizedError, ValidationError } from '../config/env.js';

export const AUTH_MODE_HEADER = 'x-intentos-auth-mode';
export const STORE_ID_HEADER = 'x-spree-store-id';

export type IntentOsAuthMode = 'user_jwt' | 'service';

export type IntentOsAuthContext =
  | {
      mode: 'user_jwt';
      userJwt: string;
      storeId: string;
      jwtVerified: false;
    }
  | {
      mode: 'service';
    };

function timingSafeMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function extractBearerToken(req: Request): string | null {
  const header = req.header('authorization');
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length);
  if (token.length === 0 || /[\s\x00-\x1f\x7f]/.test(token)) {
    return null;
  }
  return token;
}

function hasJwtStructure(token: string): boolean {
  const segments = token.split('.');
  return segments.length === 3 && segments.every((segment) => segment.length > 0 && !/\s/.test(segment));
}

function isValidStoreId(storeId: string): boolean {
  return storeId.length > 0 && !/[,\s\x00-\x1f\x7f]/.test(storeId);
}

export function getAuthContext(res: Response): IntentOsAuthContext | undefined {
  return res.locals.authContext as IntentOsAuthContext | undefined;
}

export function requireIntentOsAuth(expectedServiceToken: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const rawMode = req.header(AUTH_MODE_HEADER)?.trim();
    if (rawMode !== 'user_jwt' && rawMode !== 'service') {
      next(new ValidationError('Missing or unsupported X-IntentOS-Auth-Mode header'));
      return;
    }

    const token = extractBearerToken(req);
    if (!token) {
      next(new UnauthorizedError('Missing or invalid Authorization header'));
      return;
    }

    if (rawMode === 'service') {
      if (!timingSafeMatches(token, expectedServiceToken)) {
        next(new UnauthorizedError('Invalid IntentOS API token'));
        return;
      }

      const context: IntentOsAuthContext = { mode: 'service' };
      res.locals.authContext = context;
      next();
      return;
    }

    // user_jwt mode: never fall back to service-token authentication.
    if (timingSafeMatches(token, expectedServiceToken)) {
      next(new UnauthorizedError('Service token is not permitted in user_jwt mode'));
      return;
    }

    if (!hasJwtStructure(token)) {
      next(new UnauthorizedError('Malformed bearer JWT'));
      return;
    }

    const storeId = req.header(STORE_ID_HEADER)?.trim();
    if (!storeId || !isValidStoreId(storeId)) {
      next(new ValidationError('Missing or invalid X-Spree-Store-Id header'));
      return;
    }

    const context: IntentOsAuthContext = {
      mode: 'user_jwt',
      userJwt: token,
      storeId,
      // Signature, expiry, audience, and store membership are verified by Spree in a later phase.
      jwtVerified: false,
    };
    res.locals.authContext = context;
    next();
  };
}

// Preserves the existing export name used by app.ts without modifying app.ts.
export const requireServiceAuth = requireIntentOsAuth;
