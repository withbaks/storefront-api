import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module';
import { CouponsModule } from '../coupons/coupons.module';
import { InventoryModule } from '../inventory/inventory.module';
import { JobsModule } from '../jobs/jobs.module';
import { PAYMENT_PROVIDER } from './providers/payment-provider.interface';
import { PaystackPaymentProvider } from './providers/paystack.provider';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

@Module({
  imports: [CommonModule, InventoryModule, CouponsModule, JobsModule],
  controllers: [PaymentsController],
  providers: [
    PaymentsService,
    PaystackPaymentProvider,
    { provide: PAYMENT_PROVIDER, useExisting: PaystackPaymentProvider },
  ],
  exports: [PaymentsService, PAYMENT_PROVIDER],
})
export class PaymentsModule {}
