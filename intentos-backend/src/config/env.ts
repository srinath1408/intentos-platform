import { z } from 'zod';

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ConfigError extends AppError {
  constructor(message: string, details?: unknown) {
    super(503, 'configuration_error', message, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'unauthorized', message);
  }
}

export class UnsupportedIntentError extends AppError {
  constructor(message: string, details?: unknown) {
    super(422, 'unsupported_intent', message, details);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(400, 'validation_error', message, details);
  }
}

export class SpreeApiError extends AppError {
  constructor(statusCode: number, message: string, details?: unknown) {
    super(statusCode, 'spree_api_error', message, details);
  }
}

const EnvSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    INTENTOS_API_TOKEN: z.string().min(1, 'INTENTOS_API_TOKEN is required'),
    SPREE_API_URL: z.string().url('SPREE_API_URL must be a valid URL'),
    SPREE_API_KEY: z.string().min(1).optional(),
    SPREE_ADMIN_TOKEN: z.string().min(1).optional(),
    SPREE_STORE_ID: z.string().min(1).optional(),
    SPREE_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(10000),
    GEMINI_API_KEY: z.string().min(1).optional(),
    LLM_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
    LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(15000).default(4000),
    CONVERSATION_DB_PATH: z.string().min(1).optional(),
  })
  .refine((env) => Boolean(env.SPREE_API_KEY || env.SPREE_ADMIN_TOKEN), {
    message: 'Either SPREE_API_KEY or SPREE_ADMIN_TOKEN must be configured',
    path: ['SPREE_API_KEY'],
  });

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new ConfigError('Invalid IntentOS backend configuration', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return parsed.data;
}
