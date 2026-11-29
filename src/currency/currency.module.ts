import { Global, Module } from '@nestjs/common';
import { CurrenciesController } from './currencies.controller';
import { CurrencyService } from './currency.service';
import { StoreCurrencyService } from './store-currency.service';

@Global()
@Module({
  controllers: [CurrenciesController],
  providers: [StoreCurrencyService, CurrencyService],
  exports: [CurrencyService, StoreCurrencyService],
})
export class CurrencyModule {}
