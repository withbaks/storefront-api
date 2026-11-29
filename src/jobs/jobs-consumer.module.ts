import { Module, OnModuleInit } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { JobsProducerModule } from './jobs-producer.module';
import { JobsService } from './jobs.service';
import {
  EmailProcessor,
  MaintenanceProcessor,
  NotificationProcessor,
  OrderProcessor,
} from './processors';
import { EMAIL_PROVIDER } from './email/email.provider';
import { ConfigurableEmailProvider } from './email/configurable-email.provider';

/**
 * Worker-side jobs: consume queues. Import only from WorkerModule.
 */
@Module({
  imports: [JobsProducerModule, InventoryModule],
  providers: [
    EmailProcessor,
    OrderProcessor,
    NotificationProcessor,
    MaintenanceProcessor,
    ConfigurableEmailProvider,
    { provide: EMAIL_PROVIDER, useExisting: ConfigurableEmailProvider },
  ],
  exports: [JobsProducerModule],
})
export class JobsConsumerModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService) {}

  async onModuleInit(): Promise<void> {
    await this.jobs.registerMaintenanceSchedules();
  }
}

/** @deprecated Prefer JobsProducerModule (API) / JobsConsumerModule (worker) */
export { JobsProducerModule as JobsModule } from './jobs-producer.module';
