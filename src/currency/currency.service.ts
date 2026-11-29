import { Injectable } from '@nestjs/common';
import { Decimal } from '@prisma/client/runtime/library';
import { toDecimal } from '../common/utils/money';
import { StoreCurrencyService } from './store-currency.service';

@Injectable()
export class CurrencyService {
  constructor(private readonly store: StoreCurrencyService) {}

  getBaseCurrency(): string {
    return this.store.getBaseCurrency();
  }

  listSupported(): Array<{ code: string; rateFromBase: string; isBase: boolean }> {
    return this.store.listSupported();
  }

  isSupported(code: string): boolean {
    return this.store.isSupported(code);
  }

  assertSupported(code: string): string {
    return this.store.assertSupported(code);
  }

  getRate(targetCurrency: string): Decimal {
    return this.store.getRate(targetCurrency);
  }

  convertFromBase(amountBase: Decimal | string | number, targetCurrency: string): Decimal {
    const rate = this.getRate(targetCurrency);
    return toDecimal(amountBase).mul(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  convertToBase(amountTarget: Decimal | string | number, fromCurrency: string): Decimal {
    const rate = this.getRate(fromCurrency);
    return toDecimal(amountTarget).div(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  resolveDisplayCurrency(requested?: string | null): string {
    if (!requested || !requested.trim()) return this.getBaseCurrency();
    return this.assertSupported(requested.trim());
  }
}
