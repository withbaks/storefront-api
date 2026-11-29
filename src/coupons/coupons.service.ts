import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Coupon, CouponType, Prisma } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { toDecimal } from '../common/utils/money';
import { PrismaService } from '../database/prisma.service';

export type CouponValidationResult = {
  coupon: Coupon;
  discountAmount: Decimal;
};

type DbClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class CouponsService {
  constructor(private readonly prisma: PrismaService) {}

  async findByCode(code: string, tx?: DbClient) {
    const client = tx ?? this.prisma;
    return client.coupon.findFirst({
      where: {
        code: code.trim().toUpperCase(),
        deletedAt: null,
      },
    });
  }

  /**
   * Validate coupon rules: active, time window, min subtotal, usage limits.
   * Returns the coupon and computed discount for the given subtotal.
   */
  async validateForSubtotal(
    code: string,
    subtotal: Decimal | string | number,
    userId?: string,
    tx?: DbClient,
  ): Promise<CouponValidationResult> {
    const coupon = await this.findByCode(code, tx);
    if (!coupon) {
      throw new NotFoundException({
        code: 'COUPON_NOT_FOUND',
        message: 'Coupon not found',
      });
    }

    await this.assertValid(coupon, toDecimal(subtotal), userId, tx);
    const discountAmount = this.computeDiscount(coupon, toDecimal(subtotal));
    return { coupon, discountAmount };
  }

  async assertValid(
    coupon: Coupon,
    subtotal: Decimal,
    userId?: string,
    tx?: DbClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;

    if (!coupon.isActive || coupon.deletedAt) {
      throw new BadRequestException({
        code: 'COUPON_INACTIVE',
        message: 'Coupon is not active',
      });
    }

    const now = new Date();
    if (coupon.startsAt && coupon.startsAt > now) {
      throw new BadRequestException({
        code: 'COUPON_NOT_STARTED',
        message: 'Coupon is not yet valid',
      });
    }
    if (coupon.endsAt && coupon.endsAt < now) {
      throw new BadRequestException({
        code: 'COUPON_EXPIRED',
        message: 'Coupon has expired',
      });
    }

    if (coupon.minSubtotal && subtotal.lessThan(coupon.minSubtotal)) {
      throw new BadRequestException({
        code: 'COUPON_MIN_SUBTOTAL',
        message: `Order subtotal must be at least ${coupon.minSubtotal.toFixed(2)}`,
      });
    }

    if (coupon.maxRedemptions != null) {
      const totalUses = await client.couponRedemption.count({
        where: { couponId: coupon.id },
      });
      if (totalUses >= coupon.maxRedemptions) {
        throw new BadRequestException({
          code: 'COUPON_MAX_REDEMPTIONS',
          message: 'Coupon has reached its redemption limit',
        });
      }
    }

    if (userId && coupon.perUserLimit != null) {
      const userUses = await client.couponRedemption.count({
        where: { couponId: coupon.id, userId },
      });
      if (userUses >= coupon.perUserLimit) {
        throw new BadRequestException({
          code: 'COUPON_USER_LIMIT',
          message: 'You have already used this coupon the maximum number of times',
        });
      }
    }
  }

  computeDiscount(coupon: Coupon, subtotal: Decimal): Decimal {
    if (subtotal.lessThanOrEqualTo(0)) {
      return new Decimal(0);
    }

    let discount: Decimal;
    if (coupon.type === CouponType.PERCENTAGE) {
      discount = subtotal.times(coupon.value).dividedBy(100);
    } else {
      discount = toDecimal(coupon.value);
    }

    if (discount.greaterThan(subtotal)) {
      discount = subtotal;
    }
    return discount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  /**
   * Permanently consume coupon limits once payment succeeds.
   * Locks the coupon row to serialize concurrent paid redemptions.
   */
  async redeemOnPaid(
    tx: Prisma.TransactionClient,
    input: {
      couponId: string;
      orderId: string;
      userId: string;
      amount: Decimal;
      subtotalBase: Decimal;
    },
  ) {
    const existing = await tx.couponRedemption.findUnique({
      where: { orderId: input.orderId },
    });
    if (existing) {
      return existing;
    }

    await tx.$executeRaw`SELECT id FROM coupons WHERE id = ${input.couponId} FOR UPDATE`;

    const coupon = await tx.coupon.findUnique({ where: { id: input.couponId } });
    if (!coupon) {
      throw new BadRequestException({
        code: 'COUPON_NOT_FOUND',
        message: 'Coupon not found at redemption time',
      });
    }

    await this.assertValid(coupon, input.subtotalBase, input.userId, tx);

    return tx.couponRedemption.create({
      data: {
        couponId: input.couponId,
        orderId: input.orderId,
        userId: input.userId,
        amount: input.amount,
      },
    });
  }

  // ── Admin CRUD helpers ─────────────────────────────────────────────────────

  async create(data: Prisma.CouponCreateInput) {
    return this.prisma.coupon.create({
      data: {
        ...data,
        code: data.code.trim().toUpperCase(),
      },
    });
  }

  async update(id: string, data: Prisma.CouponUpdateInput) {
    return this.prisma.coupon.update({ where: { id }, data });
  }

  async softDelete(id: string) {
    return this.prisma.coupon.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
  }

  async listAdmin() {
    return this.prisma.coupon.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }
}
