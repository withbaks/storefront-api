import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { GlobalExceptionFilter } from './filters/global-exception.filter';
import { ResponseEnvelopeInterceptor } from './interceptors/response-envelope.interceptor';
import { CacheService } from './services/cache.service';
import { IdempotencyService } from './services/idempotency.service';

@Global()
@Module({
  providers: [
    IdempotencyService,
    CacheService,
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
  ],
  exports: [IdempotencyService, CacheService],
})
export class CommonModule {}
