import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { ConfigService } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './jobs/redis.module';
import { JobsConsumerModule } from './jobs/jobs-consumer.module';
import { InventoryModule } from './inventory/inventory.module';
import { Env } from './config/env.validation';
import { parseRedisUrl } from './jobs/parse-redis-url';
import { PINO_REDACT_PATHS } from './common/logging/pino-redact';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', { infer: true }),
          redact: {
            paths: [...PINO_REDACT_PATHS],
            remove: true,
          },
        },
      }),
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: parseRedisUrl(config.get('REDIS_URL', { infer: true })),
      }),
    }),
    DatabaseModule,
    RedisModule,
    InventoryModule,
    JobsConsumerModule,
  ],
})
export class WorkerModule {}
