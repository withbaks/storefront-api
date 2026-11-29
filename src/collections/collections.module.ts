import { Module } from '@nestjs/common';
import { CurrencyModule } from '../currency/currency.module';
import { MediaModule } from '../media/media.module';
import { StorageModule } from '../storage/storage.module';
import { CollectionsController } from './collections.controller';
import { CollectionsService } from './collections.service';

@Module({
  imports: [StorageModule, MediaModule, CurrencyModule],
  controllers: [CollectionsController],
  providers: [CollectionsService],
  exports: [CollectionsService],
})
export class CollectionsModule {}
