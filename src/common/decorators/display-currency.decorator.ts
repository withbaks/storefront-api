import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';

/**
 * Display currency from ?currency= or Accept-Currency header.
 * Defaults are applied in CurrencyService.resolveDisplayCurrency.
 */
export const DisplayCurrency = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const req = ctx.switchToHttp().getRequest<Request>();
    const query = typeof req.query.currency === 'string' ? req.query.currency : undefined;
    const header = req.header('accept-currency') ?? undefined;
    return query ?? header;
  },
);
