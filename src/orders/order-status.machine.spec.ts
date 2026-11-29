import { BadRequestException } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { assertAdminStatusTransition, isPaidLike } from './order-status.machine';

describe('order-status.machine', () => {
  describe('assertAdminStatusTransition', () => {
    it('allows PAID → PROCESSING and PROCESSING → SHIPPED', () => {
      expect(() =>
        assertAdminStatusTransition(OrderStatus.PAID, OrderStatus.PROCESSING),
      ).not.toThrow();
      expect(() =>
        assertAdminStatusTransition(OrderStatus.PROCESSING, OrderStatus.SHIPPED),
      ).not.toThrow();
    });

    it('rejects setting PAID manually', () => {
      expect(() =>
        assertAdminStatusTransition(OrderStatus.PAYMENT_PENDING, OrderStatus.PAID),
      ).toThrow(BadRequestException);
    });

    it('rejects refund statuses from admin transitions', () => {
      expect(() => assertAdminStatusTransition(OrderStatus.PAID, OrderStatus.REFUNDED)).toThrow(
        BadRequestException,
      );
    });

    it('rejects illegal jumps', () => {
      expect(() =>
        assertAdminStatusTransition(OrderStatus.PAYMENT_PENDING, OrderStatus.SHIPPED),
      ).toThrow(BadRequestException);
      expect(() => assertAdminStatusTransition(OrderStatus.CANCELLED, OrderStatus.PAID)).toThrow(
        BadRequestException,
      );
    });

    it('is a no-op when from === to', () => {
      expect(() => assertAdminStatusTransition(OrderStatus.PAID, OrderStatus.PAID)).not.toThrow();
    });
  });

  describe('isPaidLike', () => {
    it('returns true for fulfillment and refund-pending states', () => {
      expect(isPaidLike(OrderStatus.PAID)).toBe(true);
      expect(isPaidLike(OrderStatus.SHIPPED)).toBe(true);
      expect(isPaidLike(OrderStatus.PARTIALLY_REFUNDED)).toBe(true);
    });

    it('returns false for pending/cancelled/fully refunded', () => {
      expect(isPaidLike(OrderStatus.PAYMENT_PENDING)).toBe(false);
      expect(isPaidLike(OrderStatus.CANCELLED)).toBe(false);
      expect(isPaidLike(OrderStatus.REFUNDED)).toBe(false);
    });
  });
});
