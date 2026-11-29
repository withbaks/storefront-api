import { Decimal } from '@prisma/client/runtime/library';

export function toDecimal(value: Decimal | string | number): Decimal {
  if (value instanceof Decimal) return value;
  return new Decimal(value);
}

export function decimalToString(value: Decimal | string | number): string {
  return toDecimal(value).toFixed(2);
}

export function sumDecimals(values: Array<Decimal | string | number>): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(toDecimal(v)), new Decimal(0));
}

export function multiplyQuantity(unitPrice: Decimal | string | number, quantity: number): Decimal {
  return toDecimal(unitPrice).times(quantity);
}

/** Convert a decimal money string/number to integer minor units (cents) without float drift. */
export function decimalToMinorUnits(amount: Decimal | string | number): number {
  const d = toDecimal(amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return d.times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}
