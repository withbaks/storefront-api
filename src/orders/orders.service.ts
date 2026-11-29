import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OrderAddressType,
  OrderStatus,
  PaymentMethod,
  Prisma,
  ProductStatus,
  VariantStatus,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { randomBytes } from 'crypto';
import { CartService } from '../cart/cart.service';
import { decodeCursor, encodeCursor } from '../common/dto/pagination.dto';
import { multiplyQuantity, sumDecimals, toDecimal } from '../common/utils/money';
import { Env } from '../config/env.validation';
import { CouponsService } from '../coupons/coupons.service';
import { CurrencyService } from '../currency/currency.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { JobsService } from '../jobs/jobs.service';
import { PaymentsService } from '../payments/payments.service';
import { ShippingService } from '../shipping/shipping.service';
import { CheckoutPreviewDto } from './dto/checkout-preview.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import {
  assertAdminStatusTransition,
  assertPaymentMethodForCurrency,
} from './order-status.machine';

export type AdminOrderListQuery = {
  cursor?: string;
  limit?: number;
  status?: OrderStatus;
  q?: string;
  from?: string;
  to?: string;
};

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cartService: CartService,
    private readonly inventory: InventoryService,
    private readonly shipping: ShippingService,
    private readonly config: ConfigService<Env, true>,
    private readonly jobs: JobsService,
    private readonly currencyService: CurrencyService,
    private readonly coupons: CouponsService,
    private readonly payments: PaymentsService,
  ) {}

  async preview(userId: string, dto: CheckoutPreviewDto) {
    await this.assertEmailVerified(userId);
    const cartView = await this.cartService.getCart(userId);
    if (!cartView.items.length) {
      throw new BadRequestException({ code: 'CART_EMPTY', message: 'Cart is empty' });
    }

    const paymentCurrency = this.currencyService.resolveDisplayCurrency(dto.paymentCurrency);
    const baseCurrency = this.currencyService.getBaseCurrency();
    const exchangeRate = this.currencyService.getRate(paymentCurrency);

    const shippingMethod = await this.shipping.getById(dto.shippingMethodId, {
      activeOnly: true,
    });
    const shippingBase = toDecimal(shippingMethod.price);
    const subtotalBase = toDecimal(cartView.subtotalAmountBase);
    const discountBase = toDecimal(cartView.discountAmountBase);
    const taxRate = toDecimal(this.config.get('DEFAULT_TAX_RATE', { infer: true }));
    // Tax-inclusive: total = merchandise − discount + shipping; taxAmount is informational.
    const merchandiseAndShipping = Decimal.max(
      subtotalBase.minus(discountBase),
      new Decimal(0),
    ).plus(shippingBase);
    const taxBase = merchandiseAndShipping
      .times(taxRate)
      .dividedBy(toDecimal(1).plus(taxRate))
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const totalBase = merchandiseAndShipping.toDecimalPlaces(2);

    const convert = (amount: Decimal) =>
      this.currencyService.convertFromBase(amount, paymentCurrency);

    return {
      items: cartView.items,
      shippingMethod: {
        id: shippingMethod.id,
        name: shippingMethod.name,
        priceBase: shippingBase.toFixed(2),
        price: convert(shippingBase).toFixed(2),
      },
      shippingAddress: dto.shippingAddress,
      billingAddress: dto.billingAddress ?? dto.shippingAddress,
      coupon: cartView.coupon,
      currency: paymentCurrency,
      baseCurrency,
      exchangeRate: exchangeRate.toFixed(6),
      convention: '1_BASE_EQUALS_X_TARGET',
      taxInclusive: true,
      totals: {
        subtotal: convert(subtotalBase).toFixed(2),
        discount: convert(discountBase).toFixed(2),
        shipping: convert(shippingBase).toFixed(2),
        tax: convert(taxBase).toFixed(2),
        total: convert(totalBase).toFixed(2),
        currency: paymentCurrency,
        taxRate: taxRate.toString(),
      },
      totalsBase: {
        subtotal: subtotalBase.toFixed(2),
        discount: discountBase.toFixed(2),
        shipping: shippingBase.toFixed(2),
        tax: taxBase.toFixed(2),
        total: totalBase.toFixed(2),
        currency: baseCurrency,
      },
    };
  }

  async create(userId: string, dto: CreateOrderDto) {
    await this.assertEmailVerified(userId);

    const ttlMinutes = this.config.get('PAYMENT_RESERVATION_TTL_MINUTES', { infer: true });
    const invoiceTtlDays = this.config.get('INVOICE_RESERVATION_TTL_DAYS', { infer: true });
    const baseCurrency = this.currencyService.getBaseCurrency();
    const paymentCurrency = this.currencyService.resolveDisplayCurrency(dto.paymentCurrency);
    assertPaymentMethodForCurrency(dto.paymentMethod, paymentCurrency);
    const exchangeRate = this.currencyService.getRate(paymentCurrency);
    const taxRate = toDecimal(this.config.get('DEFAULT_TAX_RATE', { infer: true }));

    const order = await this.prisma.$transaction(async (tx) => {
      const cart = await tx.cart.findUnique({
        where: { userId },
        include: {
          coupon: true,
          items: {
            include: {
              variant: {
                include: {
                  product: true,
                  optionValues: { include: { optionValue: { include: { option: true } } } },
                },
              },
            },
          },
        },
      });

      if (!cart || cart.items.length === 0) {
        throw new BadRequestException({ code: 'CART_EMPTY', message: 'Cart is empty' });
      }

      for (const item of cart.items) {
        const { variant } = item;
        if (
          !variant ||
          variant.status !== VariantStatus.ACTIVE ||
          variant.product.deletedAt ||
          variant.product.status !== ProductStatus.ACTIVE
        ) {
          throw new BadRequestException({
            code: 'CART_ITEM_UNAVAILABLE',
            message: `Variant ${item.variantId} is no longer available for purchase`,
          });
        }
      }

      const shippingMethod = await this.shipping.getById(dto.shippingMethodId, {
        activeOnly: true,
      });

      const lineCalcs = cart.items.map((item) => {
        const unitBase = toDecimal(item.variant.price);
        const lineTotalBase = multiplyQuantity(unitBase, item.quantity);
        const unit = this.currencyService.convertFromBase(unitBase, paymentCurrency);
        const lineTotal = this.currencyService.convertFromBase(lineTotalBase, paymentCurrency);
        return { item, unitBase, lineTotalBase, unit, lineTotal };
      });
      const subtotalBase = sumDecimals(lineCalcs.map((l) => l.lineTotalBase));

      let discountBase = new Decimal(0);
      let appliedCouponId: string | null = null;
      if (cart.coupon) {
        await this.coupons.assertValid(cart.coupon, subtotalBase, userId, tx);
        discountBase = this.coupons.computeDiscount(cart.coupon, subtotalBase);
        appliedCouponId = cart.coupon.id;
      }

      const shippingBase = toDecimal(shippingMethod.price);
      const merchandiseAndShipping = Decimal.max(
        subtotalBase.minus(discountBase),
        new Decimal(0),
      ).plus(shippingBase);
      const taxBase = merchandiseAndShipping
        .times(taxRate)
        .dividedBy(toDecimal(1).plus(taxRate))
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const totalBase = merchandiseAndShipping.toDecimalPlaces(2);

      const subtotal = this.currencyService.convertFromBase(subtotalBase, paymentCurrency);
      const discount = this.currencyService.convertFromBase(discountBase, paymentCurrency);
      const shippingAmount = this.currencyService.convertFromBase(shippingBase, paymentCurrency);
      const taxAmount = this.currencyService.convertFromBase(taxBase, paymentCurrency);
      const total = this.currencyService.convertFromBase(totalBase, paymentCurrency);

      const orderNumber = this.generateOrderNumber();
      let reservationExpiresAt: Date | null = null;
      if (dto.paymentMethod === PaymentMethod.PAYSTACK) {
        reservationExpiresAt = new Date(Date.now() + ttlMinutes * 60_000);
      } else if (dto.paymentMethod === PaymentMethod.INVOICE) {
        reservationExpiresAt = new Date(Date.now() + invoiceTtlDays * 24 * 60 * 60_000);
      }

      const created = await tx.order.create({
        data: {
          orderNumber,
          userId,
          status: OrderStatus.PAYMENT_PENDING,
          paymentMethod: dto.paymentMethod,
          currency: paymentCurrency,
          baseCurrency,
          exchangeRateSnapshot: exchangeRate,
          subtotalAmount: subtotal,
          discountAmount: discount,
          shippingAmount,
          taxAmount,
          totalAmount: total,
          baseSubtotalAmount: subtotalBase,
          baseDiscountAmount: discountBase,
          baseShippingAmount: shippingBase,
          baseTaxAmount: taxBase,
          baseTotalAmount: totalBase,
          taxRateSnapshot: taxRate,
          couponCodeSnapshot: cart.coupon?.code ?? null,
          couponDiscountSnapshot: discount,
          appliedCouponId,
          shippingMethodId: shippingMethod.id,
          shippingMethodNameSnapshot: shippingMethod.name,
          customerNote: dto.customerNote,
          reservationExpiresAt,
          statusHistory: {
            create: { toStatus: OrderStatus.PAYMENT_PENDING, note: 'order_created' },
          },
          addresses: {
            create: [
              { type: OrderAddressType.SHIPPING, ...dto.shippingAddress },
              { type: OrderAddressType.BILLING, ...(dto.billingAddress ?? dto.shippingAddress) },
            ],
          },
          items: {
            create: lineCalcs.map(({ item, unit, lineTotal }) => ({
              productId: item.variant.productId,
              variantId: item.variantId,
              productNameSnapshot: item.variant.product.name,
              variantTitleSnapshot: item.variant.title,
              skuSnapshot: item.variant.sku,
              unitPriceSnapshot: unit,
              quantity: item.quantity,
              lineTotalSnapshot: lineTotal,
              attributesSnapshot: item.variant.optionValues.map((ov) => ({
                option: ov.optionValue.option.name,
                value: ov.optionValue.value,
              })) as Prisma.InputJsonValue,
            })),
          },
        },
        include: { items: true, addresses: true },
      });

      for (const { item } of lineCalcs) {
        await this.inventory.reserve(item.variantId, item.quantity, {
          tx,
          orderId: created.id,
          actorUserId: userId,
          reason: 'checkout_reservation',
        });
      }

      // Coupon limits are consumed only on PAID (webhook), not at PAYMENT_PENDING.
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({ where: { id: cart.id }, data: { couponId: null } });

      return created;
    });

    if (
      dto.paymentMethod === PaymentMethod.PAYSTACK ||
      dto.paymentMethod === PaymentMethod.INVOICE
    ) {
      await this.jobs.scheduleReservationExpiry(order.id, {
        delayMs:
          dto.paymentMethod === PaymentMethod.INVOICE
            ? invoiceTtlDays * 24 * 60 * 60_000
            : undefined,
      });
    }
    return order;
  }

  async listForUser(userId: string, cursor?: string, limit = 20) {
    const decoded = decodeCursor(cursor);
    const rows = await this.prisma.order.findMany({
      where: {
        userId,
        ...(decoded
          ? {
              OR: [
                { createdAt: { lt: new Date(decoded.createdAt) } },
                { createdAt: new Date(decoded.createdAt), id: { lt: decoded.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { items: true },
    });
    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    const next = hasMore
      ? encodeCursor(data[data.length - 1].id, data[data.length - 1].createdAt)
      : null;
    return { data, meta: { cursor: next, hasMore } };
  }

  async getForUser(userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        items: true,
        addresses: true,
        payments: {
          select: {
            id: true,
            orderId: true,
            provider: true,
            providerPaymentId: true,
            amount: true,
            currency: true,
            status: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        statusHistory: true,
        shipments: true,
      },
    });
    if (!order) {
      throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    }
    return order;
  }

  async cancel(userId: string, orderId: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, userId },
        include: { items: true },
      });
      if (!order) {
        throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
      }
      if (order.status !== OrderStatus.PAYMENT_PENDING) {
        throw new BadRequestException({
          code: 'ORDER_NOT_CANCELLABLE',
          message: 'Only payment-pending orders can be cancelled',
        });
      }

      for (const item of order.items) {
        if (item.variantId) {
          await this.inventory.release(item.variantId, item.quantity, {
            tx,
            orderId: order.id,
            actorUserId: userId,
            reason: 'customer_cancel',
          });
        }
      }

      await this.payments.cancelOpenPaymentsForOrder(order.id, tx);

      return tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.CANCELLED,
          cancelledAt: new Date(),
          appliedCouponId: null,
          statusHistory: {
            create: {
              fromStatus: OrderStatus.PAYMENT_PENDING,
              toStatus: OrderStatus.CANCELLED,
              note: 'customer_cancel',
              actorUserId: userId,
            },
          },
        },
        include: { items: true, addresses: true },
      });
    });
  }

  /**
   * Customer return / refund request after paid (or later fulfillment statuses).
   * Moves order to REFUND_PENDING; admin completes refund via admin refund API.
   */
  async requestReturn(userId: string, orderId: string, reason?: string) {
    const allowed: OrderStatus[] = [
      OrderStatus.PAID,
      OrderStatus.PROCESSING,
      OrderStatus.SHIPPED,
      OrderStatus.DELIVERED,
    ];

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, userId },
      });
      if (!order) {
        throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
      }
      if (!allowed.includes(order.status)) {
        throw new BadRequestException({
          code: 'RETURN_NOT_ALLOWED',
          message: 'Only paid or fulfilled orders can request a return',
        });
      }

      assertAdminStatusTransition(order.status, OrderStatus.REFUND_PENDING);

      return tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.REFUND_PENDING,
          statusHistory: {
            create: {
              fromStatus: order.status,
              toStatus: OrderStatus.REFUND_PENDING,
              note: reason?.trim() || 'customer_return_request',
              actorUserId: userId,
            },
          },
        },
        include: { items: true, addresses: true, statusHistory: true },
      });
    });
  }

  async expireReservation(orderId: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true },
      });
      if (!order || order.status !== OrderStatus.PAYMENT_PENDING) {
        return null;
      }

      for (const item of order.items) {
        if (item.variantId) {
          await this.inventory.release(item.variantId, item.quantity, {
            tx,
            orderId: order.id,
            reason: 'reservation_expired',
          });
        }
      }

      await this.payments.cancelOpenPaymentsForOrder(order.id, tx);

      return tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.CANCELLED,
          cancelledAt: new Date(),
          appliedCouponId: null,
          statusHistory: {
            create: {
              fromStatus: OrderStatus.PAYMENT_PENDING,
              toStatus: OrderStatus.CANCELLED,
              note: 'reservation_expired',
            },
          },
        },
      });
    });
  }

  // ── Admin ────────────────────────────────────────────────────────────────

  async adminList(query: AdminOrderListQuery) {
    const limit = query.limit ?? 20;
    const decoded = decodeCursor(query.cursor);
    const where: Prisma.OrderWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      ...(query.q?.trim()
        ? {
            OR: [
              { orderNumber: { contains: query.q.trim(), mode: 'insensitive' } },
              { user: { email: { contains: query.q.trim(), mode: 'insensitive' } } },
            ],
          }
        : {}),
      ...(decoded
        ? {
            AND: [
              {
                OR: [
                  { createdAt: { lt: new Date(decoded.createdAt) } },
                  { createdAt: new Date(decoded.createdAt), id: { lt: decoded.id } },
                ],
              },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.order.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: {
        items: true,
        user: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    const next = hasMore
      ? encodeCursor(data[data.length - 1].id, data[data.length - 1].createdAt)
      : null;
    return { data, meta: { cursor: next, hasMore } };
  }

  async adminExportCsv(query: Omit<AdminOrderListQuery, 'cursor' | 'limit'>) {
    const where: Prisma.OrderWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      ...(query.q?.trim()
        ? {
            OR: [
              { orderNumber: { contains: query.q.trim(), mode: 'insensitive' } },
              { user: { email: { contains: query.q.trim(), mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const orders = await this.prisma.order.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      take: 10_000,
      include: { user: { select: { email: true } } },
    });

    const header =
      'orderNumber,status,email,currency,totalAmount,baseCurrency,baseTotalAmount,createdAt';
    const lines = orders.map((o) =>
      [
        o.orderNumber,
        o.status,
        o.user.email,
        o.currency,
        o.totalAmount.toFixed(2),
        o.baseCurrency,
        (o.baseTotalAmount ?? o.totalAmount).toFixed(2),
        o.createdAt.toISOString(),
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(','),
    );
    return [header, ...lines].join('\n');
  }

  async getById(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: true,
        addresses: true,
        payments: {
          select: {
            id: true,
            orderId: true,
            provider: true,
            providerPaymentId: true,
            amount: true,
            currency: true,
            status: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        refunds: true,
        shipments: true,
        statusHistory: { orderBy: { createdAt: 'asc' } },
        user: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    if (!order) {
      throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    }
    return order;
  }

  async adminUpdateStatus(
    orderId: string,
    status: OrderStatus,
    actorUserId: string,
    note?: string,
    opts?: { restock?: boolean },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true },
      });
      if (!order) {
        throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
      }
      if (order.status === status) {
        return order;
      }

      assertAdminStatusTransition(order.status, status, {
        paymentMethod: order.paymentMethod,
      });

      if (status === OrderStatus.CANCELLED) {
        if (!order.paidAt) {
          for (const item of order.items) {
            if (item.variantId) {
              await this.inventory.release(item.variantId, item.quantity, {
                tx,
                orderId: order.id,
                actorUserId,
                reason: note ?? 'admin_cancel',
              });
            }
          }
        } else if (opts?.restock !== false) {
          for (const item of order.items) {
            if (item.variantId) {
              await this.inventory.returnStock(item.variantId, item.quantity, {
                tx,
                orderId: order.id,
                actorUserId,
                reason: note ?? 'admin_cancel_restock',
              });
            }
          }
        }
      }

      return tx.order.update({
        where: { id: orderId },
        data: {
          status,
          ...(status === OrderStatus.CANCELLED
            ? { cancelledAt: new Date(), appliedCouponId: null }
            : {}),
          ...(status === OrderStatus.SHIPPED ? { shippedAt: new Date() } : {}),
          ...(status === OrderStatus.DELIVERED ? { deliveredAt: new Date() } : {}),
          statusHistory: {
            create: {
              fromStatus: order.status,
              toStatus: status,
              note: note ?? 'admin_status_update',
              actorUserId,
            },
          },
        },
        include: { items: true, statusHistory: true, shipments: true },
      });
    });
  }

  async createShipment(
    orderId: string,
    input: { carrier: string; trackingNumber: string; trackingUrl?: string },
    actorUserId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id: orderId } });
      if (!order) {
        throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
      }

      const shipment = await tx.shipment.create({
        data: {
          orderId,
          carrier: input.carrier.trim(),
          trackingNumber: input.trackingNumber.trim(),
          trackingUrl: input.trackingUrl?.trim() || null,
        },
      });

      if (
        order.status === OrderStatus.PAID ||
        order.status === OrderStatus.PROCESSING ||
        (order.status === OrderStatus.PAYMENT_PENDING &&
          order.paymentMethod === PaymentMethod.PAYMENT_ON_DELIVERY)
      ) {
        assertAdminStatusTransition(order.status, OrderStatus.SHIPPED, {
          paymentMethod: order.paymentMethod,
        });
        await tx.order.update({
          where: { id: orderId },
          data: {
            status: OrderStatus.SHIPPED,
            shippedAt: new Date(),
            statusHistory: {
              create: {
                fromStatus: order.status,
                toStatus: OrderStatus.SHIPPED,
                note: `shipment:${shipment.trackingNumber}`,
                actorUserId,
              },
            },
          },
        });
      }

      await this.jobs.enqueueNotification({
        userId: order.userId,
        type: 'ORDER_SHIPPED',
        title: 'Your order has shipped',
        body: `Tracking: ${shipment.carrier} ${shipment.trackingNumber}`,
        data: { orderId, shipmentId: shipment.id },
      });

      return shipment;
    });
  }

  private async assertEmailVerified(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerifiedAt: true },
    });
    if (!user?.emailVerifiedAt) {
      throw new ForbiddenException({
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Verify your email before checkout',
      });
    }
  }

  private generateOrderNumber(): string {
    const stamp = Date.now().toString(36).toUpperCase();
    const rand = randomBytes(3).toString('hex').toUpperCase();
    return `ORD-${stamp}-${rand}`;
  }
}
