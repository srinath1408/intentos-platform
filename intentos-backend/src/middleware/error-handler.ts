import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError, SpreeApiError } from '../config/env.js';

export type ServerErrorCategory =
  | 'spree_upstream_timeout'
  | 'spree_upstream_network_error'
  | 'spree_upstream_error'
  | 'configuration_error'
  | 'internal_error';

export interface SanitizedServerErrorLog {
  level: 'error';
  event: 'intentos_server_error';
  status_code: number;
  code: string;
  category: ServerErrorCategory;
  method: string;
  path: string;
  duration_ms: number | null;
  message: string;
}

export type ErrorLogger = (entry: SanitizedServerErrorLog) => void;

const defaultLogger: ErrorLogger = (entry) => {
  console.error(JSON.stringify(entry));
};

function classifyServerError(err: AppError): ServerErrorCategory {
  if (err instanceof SpreeApiError) {
    if (err.statusCode === 504) {
      return 'spree_upstream_timeout';
    }
    if (err.statusCode === 502 && err.message === 'Unable to reach Spree Admin API') {
      return 'spree_upstream_network_error';
    }
    return 'spree_upstream_error';
  }
  if (err.code === 'configuration_error') {
    return 'configuration_error';
  }
  return 'internal_error';
}

function getDurationMs(res: Response): number | null {
  const start = res.locals?.requestStartMs;
  if (typeof start === 'number' && Number.isFinite(start)) {
    return Math.max(0, Date.now() - start);
  }
  return null;
}

function getSafePath(req: Request): string {
  const base = req.baseUrl ?? '';
  const path = req.path ?? '';
  return `${base}${path}` || '/';
}

export function createErrorHandler(logger: ErrorLogger = defaultLogger) {
  return function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'validation_error',
          message: 'Invalid request payload',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
      return;
    }

    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({
        error: {
          code: 'invalid_json',
          message: 'Malformed JSON request body',
        },
      });
      return;
    }

    if (err instanceof AppError) {
      if (err.statusCode >= 500) {
        logger({
          level: 'error',
          event: 'intentos_server_error',
          status_code: err.statusCode,
          code: err.code,
          category: classifyServerError(err),
          method: req.method,
          path: getSafePath(req),
          duration_ms: getDurationMs(res),
          message: err.message,
        });
      }

      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
      return;
    }

    logger({
      level: 'error',
      event: 'intentos_server_error',
      status_code: 500,
      code: 'internal_error',
      category: 'internal_error',
      method: req.method,
      path: getSafePath(req),
      duration_ms: getDurationMs(res),
      message: 'Unexpected internal error',
    });

    res.status(500).json({
      error: {
        code: 'internal_error',
        message: 'Unexpected internal error',
      },
    });
  };
}

export const errorHandler = createErrorHandler();
