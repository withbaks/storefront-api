import { BadRequestException } from '@nestjs/common';
import { Coupon, CouponType } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { CouponsService } from './coupons.service';

function makeCoupon(overrides: Partial<Coupon> = {}): Coupon {
  return {
    id: 'c1',
    code: 'SAVE10',
    type: CouponType.PERCENTAGE,
    value: new Decimal(10),
    minSubtotal: null,
    maxRedemptions: null,
    perUserLimit: null,
    startsAt: null,
    endsAt: null,
    isActive: true,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('CouponsService', () => {
  const prisma = {
    couponRedemption: {
      count: jest.fn(),
    },
  };
  const service = new CouponsService(prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('computeDiscount', () => {
    it('computes percentage discount capped at subtotal', () => {
      const coupon = makeCoupon({ type: CouponType.PERCENTAGE, value: new Decimal(25) });
      expect(service.computeDiscount(coupon, new Decimal(100)).toFixed(2)).toBe('25.00');
      expect(service.computeDiscount(coupon, new Decimal(10)).toFixed(2)).toBe('2.50');
    });

    it('computes fixed discount and never exceeds subtotal', () => {
      const coupon = makeCoupon({ type: CouponType.FIXED_AMOUNT, value: new Decimal(15) });
      expect(service.computeDiscount(coupon, new Decimal(100)).toFixed(2)).toBe('15.00');
      expect(service.computeDiscount(coupon, new Decimal(10)).toFixed(2)).toBe('10.00');
    });

    it('returns zero for non-positive subtotal', () => {
      const coupon = makeCoupon();
      expect(service.computeDiscount(coupon, new Decimal(0)).toFixed(2)).toBe('0.00');
    });
  });

  describe('assertValid', () => {
    it('rejects inactive coupons', async () => {
      await expect(
        service.assertValid(makeCoupon({ isActive: false }), new Decimal(50)),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects when subtotal below minimum', async () => {
      await expect(
        service.assertValid(makeCoupon({ minSubtotal: new Decimal(100) }), new Decimal(50)),
      ).rejects.toMatchObject({ response: { code: 'COUPON_MIN_SUBTOTAL' } });
    });

    it('rejects when max redemptions reached', async () => {
      prisma.couponRedemption.count.mockResolvedValue(5);
      await expect(
        service.assertValid(makeCoupon({ maxRedemptions: 5 }), new Decimal(50)),
      ).rejects.toMatchObject({ response: { code: 'COUPON_MAX_REDEMPTIONS' } });
    });

    it('passes for an active coupon within limits', async () => {
      prisma.couponRedemption.count.mockResolvedValue(0);
      await expect(
        service.assertValid(makeCoupon({ maxRedemptions: 10 }), new Decimal(50), 'u1'),
      ).resolves.toBeUndefined();
    });
  });
});
