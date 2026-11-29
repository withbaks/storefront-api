import { Decimal } from '@prisma/client/runtime/library';
import { CurrencyService } from './currency.service';
import { StoreCurrencyService } from './store-currency.service';

describe('CurrencyService', () => {
  const store = {
    getBaseCurrency: () => 'USD',
    getRate: (code: string) => {
      const rates: Record<string, string> = { USD: '1', GBP: '0.79', EUR: '0.92' };
      return new Decimal(rates[code.toUpperCase()]);
    },
    assertSupported: (code: string) => code.toUpperCase(),
    resolveDisplayCurrency: (requested?: string | null) => requested?.toUpperCase() || 'USD',
    listSupported: () => [],
    isSupported: () => true,
  } as unknown as StoreCurrencyService;

  const service = new CurrencyService(store);

  it('uses 1 BASE = X TARGET for conversion', () => {
    expect(service.convertFromBase('100', 'GBP').toFixed(2)).toBe('79.00');
    expect(service.convertFromBase('10', 'EUR').toFixed(2)).toBe('9.20');
    expect(service.convertFromBase('50', 'USD').toFixed(2)).toBe('50.00');
  });

  it('converts display filters back to base', () => {
    expect(service.convertToBase('79', 'GBP').toFixed(2)).toBe('100.00');
  });
});
