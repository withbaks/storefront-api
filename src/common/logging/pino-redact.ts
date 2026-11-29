/** Shared Pino redact paths for API and worker loggers. */
export const PINO_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-paystack-signature"]',
  'req.headers["stripe-signature"]',
  'password',
  'passwordHash',
  'token',
  'refreshToken',
  'client_secret',
  'clientSecret',
  '*.clientSecret',
  'rawPayload',
  '*.rawPayload',
  '*.token',
  'context.token',
] as const;
