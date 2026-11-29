import { Module } from '@nestjs/common';
import { BlogModule } from '../blog/blog.module';
import { CategoriesModule } from '../categories/categories.module';
import { CollectionsModule } from '../collections/collections.module';
import { CouponsModule } from '../coupons/coupons.module';
import { CustomRequestsModule } from '../custom-requests/custom-requests.module';
import { InventoryModule } from '../inventory/inventory.module';
import { MediaModule } from '../media/media.module';
import { AdminMediaController } from '../media/media.controller';
import { OrdersModule } from '../orders/orders.module';
import { PaymentsModule } from '../payments/payments.module';
import { ProductsModule } from '../products/products.module';
import { ReviewsModule } from '../reviews/reviews.module';
import { ShippingModule } from '../shipping/shipping.module';
import { StorageModule } from '../storage/storage.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AuditService } from './audit.service';

@Module({
  imports: [
    ProductsModule,
    CategoriesModule,
    CollectionsModule,
    InventoryModule,
    OrdersModule,
    PaymentsModule,
    CouponsModule,
    ShippingModule,
    ReviewsModule,
    StorageModule,
    MediaModule,
    CustomRequestsModule,
    BlogModule,
  ],
  controllers: [AdminController, AdminMediaController],
  providers: [AdminService, AuditService],
  exports: [AdminService, AuditService],
})
export class AdminModule {}
