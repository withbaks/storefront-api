import { z } from 'zod';

const PLACEHOLDER_SECRETS = new Set([
  'change-me-access-secret-min-32-chars!!',
  'change-me-refresh-secret-min-32-characters!',
  'change-me-refresh-secret-min-32-chars!',
  'change-me-refresh-secret-min-32-chars!!',
  'ci-access-secret-min-32-characters!!',
  'ci-refresh-secret-min-32-characters!',
]);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    API_PREFIX: z.string().default('api/v1'),
    DATABASE_URL: z.string().url().or(z.string().startsWith('postgresql://')),
    REDIS_URL: z.string().min(1),
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ACCESS_TTL: z.string().default('15m'),
    JWT_REFRESH_SECRET: z.string().min(32),
    JWT_REFRESH_TTL: z.string().default('7d'),
    PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().positive().default(30),
    EMAIL_VERIFY_TTL_HOURS: z.coerce.number().int().positive().default(24),
    TEAM_INVITE_TTL_HOURS: z.coerce.number().int().positive().default(72),
    PAYMENT_RESERVATION_TTL_MINUTES: z.coerce.number().int().positive().default(30),
    /** @deprecated Prefer BASE_CURRENCY; kept for backward compatibility */
    STORE_CURRENCY: z.string().length(3).optional(),
    BASE_CURRENCY: z.string().length(3).default('AED'),
    /** Comma-separated CODE:RATE where rate means 1 BASE = X TARGET. Must include BASE:1 */
    CURRENCY_RATES: z.string().min(1).default('AED:1'),
    DEFAULT_TAX_RATE: z.coerce.number().min(0).max(1).default(0.2),
    CORS_ORIGINS: z.string().default('http://localhost:3000'),
    PAYSTACK_SECRET_KEY: z.string().min(1),
    /** Same as secret key for most Paystack setups; used for HMAC webhook verification */
    PAYSTACK_WEBHOOK_SECRET: z.string().min(1),
    /** Days before unpaid invoice reservations expire */
    INVOICE_RESERVATION_TTL_DAYS: z.coerce.number().int().positive().default(7),
    S3_ENDPOINT: z.string().url(),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    S3_PUBLIC_URL: z.string().url(),
    THROTTLE_TTL_MS: z.coerce.number().int().positive().default(60_000),
    THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
    LOG_LEVEL: z.string().default('info'),
    SWAGGER_ENABLED: z.string().optional(),
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    EMAIL_PROVIDER: z.enum(['log', 'resend']).default('log'),
    EMAIL_FROM: z.string().default('noreply@example.com'),
    RESEND_API_KEY: z.string().optional(),
    /** Storefront origin for clickable verify/reset links (no trailing slash) */
    FRONTEND_URL: z.string().url().default('http://localhost:5173'),
    /** Optional Sentry DSN for error tracking */
    SENTRY_DSN: z.string().optional(),
    /** Documented for operators; prefer embedding connection_limit in DATABASE_URL */
    DATABASE_CONNECTION_LIMIT: z.coerce.number().int().positive().optional(),
    S3_UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(5_242_880),
    /** When true, product image URLs use short-lived signed GETs instead of public URLs */
    S3_PRIVATE_READS: z
      .string()
      .optional()
      .transform((v) => v === 'true' || v === '1'),
    /** Optional inbox for new custom-request notifications; falls back to first ADMIN user email */
    CUSTOM_REQUEST_NOTIFY_EMAIL: z.string().email().optional(),
    /** Google OAuth (Continue with Gmail). Both ID + secret required to enable. */
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    /** Exact redirect URI registered in Google Cloud (e.g. http://localhost:8000/api/v1/auth/google/callback) */
    GOOGLE_CALLBACK_URL: z.string().url().optional(),
  })
  .superRefine((data, ctx) => {
    const googleId = data.GOOGLE_CLIENT_ID;
    const googleSecret = data.GOOGLE_CLIENT_SECRET;
    const googleCallback = data.GOOGLE_CALLBACK_URL;
    const googlePartial = Boolean(googleId || googleSecret || googleCallback);
    const googleComplete = Boolean(googleId && googleSecret && googleCallback);
    if (googlePartial && !googleComplete) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GOOGLE_CLIENT_ID'],
        message:
          'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_CALLBACK_URL are all required to enable Google login',
      });
    }
    if (data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
      });
    }
    if (data.NODE_ENV === 'production') {
      if (
        PLACEHOLDER_SECRETS.has(data.JWT_ACCESS_SECRET) ||
        PLACEHOLDER_SECRETS.has(data.JWT_REFRESH_SECRET)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_ACCESS_SECRET'],
          message: 'Production must not use placeholder JWT secrets',
        });
      }
    }
  })
  .transform((data) => {
    const swaggerDefault = data.NODE_ENV === 'production' ? false : true;
    const swaggerEnabled =
      data.SWAGGER_ENABLED === undefined
        ? swaggerDefault
        : data.SWAGGER_ENABLED !== 'false' && data.SWAGGER_ENABLED !== '0';
    return {
      ...data,
      SWAGGER_ENABLED: swaggerEnabled,
      TRUST_PROXY: data.TRUST_PROXY ?? false,
      S3_PRIVATE_READS: data.S3_PRIVATE_READS ?? false,
    };
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const withDefaults = { ...config };
  if (!withDefaults.BASE_CURRENCY && withDefaults.STORE_CURRENCY) {
    withDefaults.BASE_CURRENCY = withDefaults.STORE_CURRENCY;
  }
  if (!withDefaults.CURRENCY_RATES && withDefaults.BASE_CURRENCY) {
    withDefaults.CURRENCY_RATES = `${String(withDefaults.BASE_CURRENCY).toUpperCase()}:1`;
  }
  const parsed = envSchema.safeParse(withDefaults);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
