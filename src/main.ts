import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { Env } from './config/env.validation';
import { json, raw } from 'express';
import { ApiErrorResponseDto, ApiSuccessResponseDto } from './common/dto/api-response';
import { initErrorTracking } from './common/observability/error-tracking';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true, rawBody: true });
  const config = app.get(ConfigService<Env, true>);
  initErrorTracking(config);
  const logger = app.get(Logger);
  app.useLogger(logger);

  const prefix = config.get('API_PREFIX', { infer: true });
  app.setGlobalPrefix(prefix);

  app.use(helmet());
  if (config.get('TRUST_PROXY', { infer: true })) {
    const http = app.getHttpAdapter().getInstance() as { set?: (k: string, v: number) => void };
    http.set?.('trust proxy', 1);
  }
  const origins = config
    .get('CORS_ORIGINS', { infer: true })
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({ origin: origins, credentials: true });

  app.use(`/${prefix}/webhooks/payments/paystack`, raw({ type: 'application/json' }));
  app.use(json({ limit: '1mb' }));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  const swagger = new DocumentBuilder()
    .setTitle('E-Commerce API')
    .setDescription(
      [
        'Single-vendor e-commerce backend (modular monolith).',
        '',
        '## Response envelope',
        'All JSON responses use `{ statusCode, success, message, data|errors, timestamp, requestId? }`.',
        '',
        '## Multi-currency',
        'Catalog prices are stored in `BASE_CURRENCY`.',
        'Pass `?currency=` or `Accept-Currency` for display conversion.',
        'At checkout, set `paymentCurrency` to charge in a supported currency.',
        'Rate convention: **1 BASE = X TARGET** (managed in DB; admin `/admin/currencies`, public `GET /currencies`).',
        'Order/payment amounts and the exchange rate are snapshotted and never recalculated.',
      ].join('\n'),
    )
    .setVersion('1.0')
    .addBearerAuth()
    .addTag('auth', 'Registration, login, tokens, password reset')
    .addTag('users', 'Profile and addresses')
    .addTag('products', 'Public catalog')
    .addTag('categories', 'Public categories')
    .addTag('collections', 'Public collections')
    .addTag('cart', 'Authenticated cart')
    .addTag('orders', 'Checkout and order history')
    .addTag('payments', 'Payment initiation and Paystack webhooks')
    .addTag('currencies', 'Supported currencies and conversion')
    .addTag('shipping', 'Shipping methods')
    .addTag('reviews', 'Product reviews')
    .addTag('wishlist', 'Wishlist')
    .addTag('notifications', 'In-app notifications')
    .addTag('custom-requests', 'Guest custom requests (product-linked or standalone)')
    .addTag('admin', 'Admin operations (Role.ADMIN)')
    .addTag('health', 'Liveness and readiness')
    .build();

  const document = SwaggerModule.createDocument(app, swagger, {
    extraModels: [ApiSuccessResponseDto, ApiErrorResponseDto],
  });
  if (config.get('SWAGGER_ENABLED', { infer: true })) {
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
        tagsSorter: 'alpha',
        operationsSorter: 'alpha',
      },
    });
  }

  app.enableShutdownHooks();

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  logger.log(`API listening on :${port}/${prefix}`);
}

bootstrap();
