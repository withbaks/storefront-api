import { Module } from '@nestjs/common';
import { JobsProducerModule } from './jobs-producer.module';

/**
 * Back-compat alias: API apps import JobsModule → producer only (no processors).
 */
@Module({
  imports: [JobsProducerModule],
  exports: [JobsProducerModule],
})
export class JobsModule {}
