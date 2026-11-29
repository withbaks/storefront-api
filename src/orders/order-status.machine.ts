import { BadRequestException } from '@nestjs/common';
import { OrderStatus, PaymentMethod } from '@prisma/client';

/**
 * Allowed admin-driven transitions.
 * Payment-driven statuses (PAID, REFUNDED*) are applied by payment flows / confirm-payment.
 *
 * Tax contract: order.total = merchandise − discount + shipping (tax-inclusive).
 * taxAmount is informational; clients must not add it again.
 */
const ALLOWED: Record<OrderStatus, ReadonlySet<OrderStatus>> = {
  [OrderStatus.PAYMENT_PENDING]: new Set([OrderStatus.CANCELLED]),
  [OrderStatus.PAID]: new Set([
    OrderStatus.PROCESSING,
    OrderStatus.SHIPPED,
    OrderStatus.CANCELLED,
    OrderStatus.REFUND_PENDING,
  ]),
  [OrderStatus.PROCESSING]: new Set([
    OrderStatus.SHIPPED,
    OrderStatus.CANCELLED,
    OrderStatus.REFUND_PENDING,
  ]),
  [OrderStatus.SHIPPED]: new Set([OrderStatus.DELIVERED, OrderStatus.REFUND_PENDING]),
  [OrderStatus.DELIVERED]: new Set([OrderStatus.REFUND_PENDING]),
  [OrderStatus.CANCELLED]: new Set(),
  [OrderStatus.REFUND_PENDING]: new Set([OrderStatus.PARTIALLY_REFUNDED, OrderStatus.REFUNDED]),
  [OrderStatus.PARTIALLY_REFUNDED]: new Set([OrderStatus.REFUNDED, OrderStatus.REFUND_PENDING]),
  [OrderStatus.REFUNDED]: new Set(),
};

/** COD may be fulfilled before cash is collected. */
const COD_PENDING_ALLOWED = new Set<OrderStatus>([
  OrderStatus.CANCELLED,
  OrderStatus.PROCESSING,
  OrderStatus.SHIPPED,
  OrderStatus.DELIVERED,
]);

export function assertAdminStatusTransition(
  from: OrderStatus,
  to: OrderStatus,
  opts?: { paymentMethod?: PaymentMethod },
): void {
  if (from === to) return;

  if (to === OrderStatus.PAID) {
    throw new BadRequestException({
      code: 'INVALID_STATUS_TRANSITION',
      message: 'PAID can only be set via payment confirmation (Paystack webhook or confirm-payment)',
    });
  }

  if (to === OrderStatus.PARTIALLY_REFUNDED || to === OrderStatus.REFUNDED) {
    throw new BadRequestException({
      code: 'INVALID_STATUS_TRANSITION',
      message: 'Refund statuses are set by the refund flow',
    });
  }

  if (
    from === OrderStatus.PAYMENT_PENDING &&
    opts?.paymentMethod === PaymentMethod.PAYMENT_ON_DELIVERY &&
    COD_PENDING_ALLOWED.has(to)
  ) {
    return;
  }

  const allowed = ALLOWED[from];
  if (!allowed?.has(to)) {
    throw new BadRequestException({
      code: 'INVALID_STATUS_TRANSITION',
      message: `Cannot transition order from ${from} to ${to}`,
    });
  }
}

export function isPaidLike(status: OrderStatus): boolean {
  return (
    status === OrderStatus.PAID ||
    status === OrderStatus.PROCESSING ||
    status === OrderStatus.SHIPPED ||
    status === OrderStatus.DELIVERED ||
    status === OrderStatus.REFUND_PENDING ||
    status === OrderStatus.PARTIALLY_REFUNDED
  );
}

export function assertPaymentMethodForCurrency(
  paymentMethod: PaymentMethod,
  currency: string,
): void {
  const code = currency.trim().toUpperCase();
  if (paymentMethod === PaymentMethod.PAYSTACK && code !== 'NGN') {
    throw new BadRequestException({
      code: 'PAYMENT_METHOD_UNAVAILABLE',
      message: 'Paystack is only available for NGN checkouts',
    });
  }
  if (paymentMethod === PaymentMethod.INVOICE && code === 'NGN') {
    throw new BadRequestException({
      code: 'PAYMENT_METHOD_UNAVAILABLE',
      message: 'Pay by invoice is only available for non-NGN checkouts',
    });
  }
}
