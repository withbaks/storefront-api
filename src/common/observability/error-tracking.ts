import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../../config/env.validation';

const logger = new Logger('ErrorTracking');

/**
 * Lightweight error-tracking hook. When SENTRY_DSN is set, logs that Sentry
 * should be wired (SDK optional dependency). Always safe no-op without DSN.
 */
export function initErrorTracking(config: ConfigService<Env, true>): void {
  const dsn = config.get('SENTRY_DSN', { infer: true });
  if (!dsn) {
    return;
  }
  // Avoid hard dependency on @sentry/node — operators can add it later.
  // Capture uncaught errors to process log with a clear marker for APM agents.
  process.on('uncaughtException', (err) => {
    logger.error({ err: err.message, stack: err.stack, sentry: true }, 'uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    logger.error(
      {
        err: reason instanceof Error ? reason.message : String(reason),
        sentry: true,
      },
      'unhandledRejection',
    );
  });
  logger.log('Error tracking enabled (SENTRY_DSN set; install @sentry/node for full APM)');
}
