import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/roles.decorator';
import { CurrencyService } from './currency.service';

@ApiTags('currencies')
@Controller('currencies')
export class CurrenciesController {
  constructor(private readonly currency: CurrencyService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'List supported currencies and rates (1 BASE = X TARGET)' })
  list() {
    return {
      baseCurrency: this.currency.getBaseCurrency(),
      currencies: this.currency.listSupported(),
      convention: '1_BASE_EQUALS_X_TARGET',
    };
  }

  @Public()
  @Get('convert')
  @ApiOperation({ summary: 'Convert a base-currency amount into a target currency' })
  @ApiQuery({ name: 'amount', required: true, example: '19.99' })
  @ApiQuery({ name: 'to', required: true, example: 'GBP' })
  convert(@Query('amount') amount: string, @Query('to') to: string) {
    const target = this.currency.assertSupported(to);
    const converted = this.currency.convertFromBase(amount, target);
    return {
      baseCurrency: this.currency.getBaseCurrency(),
      amountBase: amount,
      currency: target,
      exchangeRate: this.currency.getRate(target).toFixed(6),
      amount: converted.toFixed(2),
    };
  }
}
