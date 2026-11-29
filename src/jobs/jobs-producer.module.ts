import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { EMAIL_QUEUE, MAINTENANCE_QUEUE, NOTIFICATION_QUEUE, ORDER_QUEUE } from './queue.constants';
import { JobsService } from './jobs.service';

/**
 * API-side jobs: register queues + producer service only (no @Processor).
 */
@Module({
  imports: [
    BullModule.registerQueue(
      { name: EMAIL_QUEUE },
      { name: ORDER_QUEUE },
      { name: NOTIFICATION_QUEUE },
      { name: MAINTENANCE_QUEUE },
    ),
  ],
  providers: [JobsService],
  exports: [BullModule, JobsService],
})
export class JobsProducerModule {}
