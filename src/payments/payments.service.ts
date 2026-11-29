import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OrderStatus,
  Payment,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { randomUUID } from 'crypto';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { IdempotencyService } from '../common/services/idempotency.service';
import { toDecimal } from '../common/utils/money';
import { Env } from '../config/env.validation';
import { CouponsService } from '../coupons/coupons.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { JobsService } from '../jobs/jobs.service';
import { PAYMENT_PROVIDER, PaymentProvider } from './providers/payment-provider.interface';

export type PublicPayment = {
  id: string;
  orderId: string;
  provider: string;
  providerPaymentId: string;
  amount: string;
  currency: string;
  status: PaymentStatus;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentInstructionsView = {
  bankName: string;
  accountName: string;
  accountNumber: string;
  bankCode: string | null;
  mobileMoneyProvider: string | null;
  mobileMoneyNumber: string | null;
  mobileMoneyName: string | null;
  instructions: string | null;
  updatedAt: Date;
};

export type OrderPaymentInstructionsView = PaymentInstructionsView & {
  orderId: string;
  orderNumber: string;
  amount: string;
  currency: string;
  reference: string;
  payUrl: string;
  status: OrderStatus;
};

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly idempotency: IdempotencyService,
    private readonly coupons: CouponsService,
    private readonly jobs: JobsService,
    private readonly config: ConfigService<Env, true>,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  toPublicPayment(payment: Payment): PublicPayment {
    return {
      id: payment.id,
      orderId: payment.orderId,
      provider: payment.provider,
      providerPaymentId: payment.providerPaymentId,
      amount: payment.amount.toFixed(2),
      currency: payment.currency,
      status: payment.status,
      createdAt: payment.createdAt,
      updatedAt: payment.updatedAt,
    };
  }

  private frontendUrl() {
    return this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
  }

  async getPaymentInstructions(): Promise<PaymentInstructionsView> {
    const row = await this.ensurePaymentInstructions();
    return this.toInstructionsView(row);
  }

  async updatePaymentInstructions(input: {
    bankName: string;
    accountName: string;
    accountNumber: string;
    bankCode?: string | null;
    mobileMoneyProvider?: string | null;
    mobileMoneyNumber?: string | null;
    mobileMoneyName?: string | null;
    instructions?: string | null;
  }): Promise<PaymentInstructionsView> {
    await this.ensurePaymentInstructions();
    const row = await this.prisma.paymentInstructions.update({
      where: { id: 'default' },
      data: {
        bankName: input.bankName.trim(),
        accountName: input.accountName.trim(),
        accountNumber: input.accountNumber.trim(),
        bankCode: input.bankCode?.trim() || null,
        mobileMoneyProvider: input.mobileMoneyProvider?.trim() || null,
        mobileMoneyNumber: input.mobileMoneyNumber?.trim() || null,
        mobileMoneyName: input.mobileMoneyName?.trim() || null,
        instructions: input.instructions?.trim() || null,
      },
    });
    return this.toInstructionsView(row);
  }

  async getOrderPaymentInstructions(
    userId: string,
    orderId: string,
  ): Promise<OrderPaymentInstructionsView> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
    });
    if (!order) {
      throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    }
    if (order.paymentMethod !== PaymentMethod.INVOICE) {
      throw new BadRequestException({
        code: 'PAYMENT_METHOD_MISMATCH',
        message: 'Payment instructions are only available for invoice orders',
      });
    }
    const instructions = await this.getPaymentInstructions();
    return {
      ...instructions,
      orderId: order.id,
      orderNumber: order.orderNumber,
      amount: order.totalAmount.toFixed(2),
      currency: order.currency,
      reference: order.orderNumber,
      payUrl: `${this.frontendUrl()}/checkout/invoice/${order.id}`,
      status: order.status,
    };
  }

  async initiate(user: AuthUser, orderId: string, idempotencyKey: string) {
    if (!idempotencyKey?.trim()) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key header is required',
      });
    }

    const requestHash = this.idempotency.hashBody({ orderId });
    const begin = await this.idempotency.begin({
      key: idempotencyKey,
      userId: user.id,
      method: 'POST',
      path: `/orders/${orderId}/payments`,
      requestHash,
    });
    if (begin.kind === 'replay') {
      return { replay: true as const, status: begin.responseCode, body: begin.responseBody };
    }

    try {
      const order = await this.prisma.order.findFirst({
        where: { id: orderId, userId: user.id },
        include: { user: true },
      });
      if (!order) {
        throw new NotFoundException({
          code: 'ORDER_NOT_FOUND',
          message: 'Order not found',
        });
      }
      if (order.status !== OrderStatus.PAYMENT_PENDING) {
        throw new BadRequestException({
          code: 'ORDER_NOT_PAYABLE',
          message: 'Order is not awaiting payment',
        });
      }

      const openStatuses: PaymentStatus[] = [
        PaymentStatus.PENDING,
        PaymentStatus.REQUIRES_ACTION,
      ];
      const existingOpen = await this.prisma.payment.findFirst({
        where: {
          orderId: order.id,
          status: { in: openStatuses },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (existingOpen) {
        const body = await this.buildInitiateBody(order, existingOpen, true);
        await this.idempotency.complete(begin.recordId, 200, body);
        return { replay: false as const, status: 200 as const, body };
      }

      let body: Record<string, unknown>;
      let statusCode: 200 | 201 = 201;

      if (order.paymentMethod === PaymentMethod.PAYSTACK) {
        const created = await this.provider.createPayment({
          amount: order.totalAmount.toFixed(2),
          currency: order.currency,
          orderId: order.id,
          email: order.user.email,
          callbackUrl: `${this.frontendUrl()}/orders/${order.id}`,
          metadata: { orderNumber: order.orderNumber },
        });

        const paymentResult = await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT id FROM orders WHERE id = ${order.id} FOR UPDATE`;
          const stillPending = await tx.order.findFirst({
            where: { id: order.id, status: OrderStatus.PAYMENT_PENDING },
          });
          if (!stillPending) {
            await this.provider.cancelPayment(created.providerPaymentId).catch(() => undefined);
            throw new BadRequestException({
              code: 'ORDER_NOT_PAYABLE',
              message: 'Order is not awaiting payment',
            });
          }

          const raced = await tx.payment.findFirst({
            where: {
              orderId: order.id,
              status: { in: openStatuses },
            },
          });
          if (raced) {
            await this.provider.cancelPayment(created.providerPaymentId).catch(() => undefined);
            return { payment: raced, reused: true as const };
          }

          const row = await tx.payment.create({
            data: {
              orderId: order.id,
              provider: this.provider.providerName,
              providerPaymentId: created.providerPaymentId,
              amount: order.totalAmount,
              currency: order.currency,
              status:
                created.status === 'REQUIRES_ACTION'
                  ? PaymentStatus.REQUIRES_ACTION
                  : PaymentStatus.PENDING,
              rawPayload: {
                ...(created.rawPayload as object),
                authorizationUrl: created.authorizationUrl,
                accessCode: created.accessCode,
              } as Prisma.InputJsonValue,
            },
          });
          return { payment: row, reused: false as const };
        });

        statusCode = paymentResult.reused ? 200 : 201;
        body = await this.buildInitiateBody(order, paymentResult.payment, paymentResult.reused, {
          authorizationUrl: created.authorizationUrl,
          accessCode: created.accessCode,
        });
      } else if (order.paymentMethod === PaymentMethod.INVOICE) {
        const payment = await this.prisma.payment.create({
          data: {
            orderId: order.id,
            provider: 'invoice',
            providerPaymentId: `inv_${order.orderNumber}_${randomUUID().slice(0, 8)}`,
            amount: order.totalAmount,
            currency: order.currency,
            status: PaymentStatus.PENDING,
            rawPayload: { method: 'invoice' },
          },
        });
        body = await this.buildInitiateBody(order, payment, false);
        await this.enqueueInvoiceEmail(order.user.email, order);
      } else {
        // PAYMENT_ON_DELIVERY
        const payment = await this.prisma.payment.create({
          data: {
            orderId: order.id,
            provider: 'cod',
            providerPaymentId: `cod_${order.orderNumber}_${randomUUID().slice(0, 8)}`,
            amount: order.totalAmount,
            currency: order.currency,
            status: PaymentStatus.PENDING,
            rawPayload: { method: 'payment_on_delivery' },
          },
        });
        body = await this.buildInitiateBody(order, payment, false);
      }

      await this.idempotency.complete(begin.recordId, statusCode, body);
      return { replay: false as const, status: statusCode, body };
    } catch (err) {
      await this.idempotency.fail(begin.recordId);
      throw err;
    }
  }

  private async buildInitiateBody(
    order: {
      id: string;
      orderNumber: string;
      totalAmount: Decimal;
      currency: string;
      paymentMethod: PaymentMethod;
      status: OrderStatus;
    },
    payment: Payment,
    reused: boolean,
    extras?: { authorizationUrl?: string | null; accessCode?: string | null },
  ) {
    const base = {
      payment: this.toPublicPayment(payment),
      reused,
      authorizationUrl: null as string | null,
      accessCode: null as string | null,
      clientSecret: null as string | null,
      instructions: null as OrderPaymentInstructionsView | null,
    };

    if (order.paymentMethod === PaymentMethod.PAYSTACK) {
      const raw = payment.rawPayload as {
        authorizationUrl?: string;
        access_code?: string;
        accessCode?: string;
        authorization_url?: string;
      } | null;
      base.authorizationUrl =
        extras?.authorizationUrl ??
        raw?.authorizationUrl ??
        raw?.authorization_url ??
        null;
      base.accessCode =
        extras?.accessCode ?? raw?.accessCode ?? raw?.access_code ?? null;
      return base;
    }

    if (order.paymentMethod === PaymentMethod.INVOICE) {
      const instructions = await this.getPaymentInstructions();
      base.instructions = {
        ...instructions,
        orderId: order.id,
        orderNumber: order.orderNumber,
        amount: order.totalAmount.toFixed(2),
        currency: order.currency,
        reference: order.orderNumber,
        payUrl: `${this.frontendUrl()}/checkout/invoice/${order.id}`,
        status: order.status,
      };
      return base;
    }

    return base;
  }

  private async enqueueInvoiceEmail(
    email: string,
    order: { id: string; orderNumber: string; totalAmount: Decimal; currency: string },
  ) {
    const payUrl = `${this.frontendUrl()}/checkout/invoice/${order.id}`;
    await this.jobs.enqueueEmail({
      to: email,
      subject: `Invoice for order ${order.orderNumber}`,
      template: 'order-invoice',
      context: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        amount: order.totalAmount.toFixed(2),
        currency: order.currency,
        payUrl,
        link: payUrl,
      },
    });
  }

  async getForUser(userId: string, paymentId: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, order: { userId } },
    });
    if (!payment) {
      throw new NotFoundException({
        code: 'PAYMENT_NOT_FOUND',
        message: 'Payment not found',
      });
    }
    return this.toPublicPayment(payment);
  }

  async cancelOpenPaymentsForOrder(orderId: string, tx?: Prisma.TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    const open = await client.payment.findMany({
      where: {
        orderId,
        status: { in: [PaymentStatus.PENDING, PaymentStatus.REQUIRES_ACTION] },
      },
    });
    for (const p of open) {
      if (p.provider === this.provider.providerName) {
        await this.provider.cancelPayment(p.providerPaymentId).catch((err) => {
          this.logger.warn(
            {
              paymentId: p.id,
              err: err instanceof Error ? err.message : String(err),
            },
            'Failed to cancel provider payment on order cancel',
          );
        });
      }
      await client.payment.update({
        where: { id: p.id },
        data: { status: PaymentStatus.CANCELLED },
      });
    }
  }

  async confirmOfflinePayment(orderId: string, actorUserId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { items: true, payments: { orderBy: { createdAt: 'desc' } } },
      });
      if (!order) {
        throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
      }
      if (
        order.paymentMethod !== PaymentMethod.PAYMENT_ON_DELIVERY &&
        order.paymentMethod !== PaymentMethod.INVOICE
      ) {
        throw new BadRequestException({
          code: 'PAYMENT_METHOD_MISMATCH',
          message: 'Only COD and invoice orders can be confirmed manually',
        });
      }
      if (order.status === OrderStatus.PAID) {
        return { alreadyPaid: true as const, order, userId: order.userId };
      }
      if (
        order.status !== OrderStatus.PAYMENT_PENDING &&
        order.status !== OrderStatus.PROCESSING &&
        order.status !== OrderStatus.SHIPPED &&
        order.status !== OrderStatus.DELIVERED
      ) {
        throw new BadRequestException({
          code: 'ORDER_NOT_PAYABLE',
          message: 'Order cannot be marked paid in its current status',
        });
      }

      const openPayment =
        order.payments.find(
          (p) =>
            p.status === PaymentStatus.PENDING || p.status === PaymentStatus.REQUIRES_ACTION,
        ) ?? order.payments[0];

      if (openPayment) {
        await tx.payment.update({
          where: { id: openPayment.id },
          data: { status: PaymentStatus.SUCCEEDED },
        });
      } else {
        await tx.payment.create({
          data: {
            orderId: order.id,
            provider: order.paymentMethod === PaymentMethod.INVOICE ? 'invoice' : 'cod',
            providerPaymentId: `manual_${order.orderNumber}_${randomUUID().slice(0, 8)}`,
            amount: order.totalAmount,
            currency: order.currency,
            status: PaymentStatus.SUCCEEDED,
            rawPayload: { confirmedBy: actorUserId },
          },
        });
      }

      // Inventory sale only when coming from pending reservation (not already fulfilled paths
      // that somehow already sold — sale is idempotent enough via movement log; call once from pending).
      if (order.status === OrderStatus.PAYMENT_PENDING) {
        for (const item of order.items) {
          if (item.variantId) {
            await this.inventory.sale(item.variantId, item.quantity, {
              tx,
              orderId: order.id,
              reason: 'offline_payment_confirmed',
            });
          }
        }
      }

      if (order.appliedCouponId && order.status === OrderStatus.PAYMENT_PENDING) {
        await this.coupons.redeemOnPaid(tx, {
          couponId: order.appliedCouponId,
          orderId: order.id,
          userId: order.userId,
          amount: order.discountAmount,
          subtotalBase: order.baseSubtotalAmount ?? order.subtotalAmount,
        });
      }

      const fromStatus = order.status;
      const updated = await tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.PAID,
          paidAt: new Date(),
          reservationExpiresAt: null,
          statusHistory: {
            create: {
              fromStatus,
              toStatus: OrderStatus.PAID,
              note: 'admin_confirm_payment',
              actorUserId,
            },
          },
        },
        include: { items: true, payments: true, statusHistory: true },
      });

      return { alreadyPaid: false as const, order: updated, userId: order.userId };
    });

    if (!result.alreadyPaid) {
      await this.jobs.enqueueNotification({
        userId: result.userId,
        type: 'ORDER_PAID',
        title: 'Payment received',
        body: 'Your order payment was confirmed',
        data: { orderId },
      });
    }

    return result.order;
  }

  async handlePaystackWebhook(rawBody: Buffer, signature: string) {
    const event = await this.provider.verifyWebhook(rawBody, signature);

    type WebhookResult = {
      duplicate?: boolean;
      processed?: boolean;
      ignored?: boolean;
      failed?: boolean;
      alreadySucceeded?: boolean;
      orderId?: string;
      userId?: string;
      autoRefund?: boolean;
      anomalyRefund?: boolean;
      providerPaymentId?: string;
      refundAmount?: string;
      refundCurrency?: string;
    };

    let postTx: WebhookResult;

    try {
      postTx = await this.prisma.$transaction(async (tx) => {
        try {
          await tx.processedWebhookEvent.create({
            data: {
              provider: this.provider.providerName,
              providerEventId: event.providerEventId,
              eventType: event.eventType,
              payloadHash: event.payloadHash,
            },
          });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            return { duplicate: true };
          }
          throw error;
        }

        if (event.outcome === 'ignored' || !event.paymentIntentId) {
          return { processed: true, ignored: true };
        }

        if (event.outcome === 'failed') {
          await tx.payment.updateMany({
            where: {
              provider: this.provider.providerName,
              providerPaymentId: event.paymentIntentId,
            },
            data: { status: PaymentStatus.FAILED },
          });
          return { processed: true, failed: true };
        }

        const payment = await tx.payment.findFirst({
          where: {
            provider: this.provider.providerName,
            providerPaymentId: event.paymentIntentId,
          },
          include: { order: { include: { items: true } } },
        });
        if (!payment) {
          return { processed: true, ignored: true };
        }
        if (payment.status === PaymentStatus.SUCCEEDED) {
          return { processed: true, alreadySucceeded: true };
        }

        this.assertWebhookAmountMatches(payment, event.amount, event.currency);

        if (payment.order.status === OrderStatus.CANCELLED) {
          await tx.payment.update({
            where: { id: payment.id },
            data: { status: PaymentStatus.SUCCEEDED },
          });
          this.logger.error(
            { orderId: payment.orderId, paymentId: payment.id },
            'Payment succeeded after order cancelled; auto-refund required',
          );
          return {
            processed: true,
            autoRefund: true,
            providerPaymentId: payment.providerPaymentId,
            refundAmount: payment.amount.toFixed(2),
            refundCurrency: payment.currency,
            orderId: payment.orderId,
          };
        }

        if (payment.order.status !== OrderStatus.PAYMENT_PENDING) {
          await tx.payment.update({
            where: { id: payment.id },
            data: { status: PaymentStatus.SUCCEEDED },
          });
          this.logger.error(
            {
              orderId: payment.orderId,
              paymentId: payment.id,
              orderStatus: payment.order.status,
            },
            'Anomalous payment succeeded on non-pending order; auto-refund required',
          );
          return {
            processed: true,
            anomalyRefund: true,
            providerPaymentId: payment.providerPaymentId,
            refundAmount: payment.amount.toFixed(2),
            refundCurrency: payment.currency,
            orderId: payment.orderId,
          };
        }

        await tx.payment.update({
          where: { id: payment.id },
          data: { status: PaymentStatus.SUCCEEDED },
        });

        for (const item of payment.order.items) {
          if (item.variantId) {
            await this.inventory.sale(item.variantId, item.quantity, {
              tx,
              orderId: payment.orderId,
              reason: 'payment_succeeded',
            });
          }
        }

        if (payment.order.appliedCouponId) {
          await this.coupons.redeemOnPaid(tx, {
            couponId: payment.order.appliedCouponId,
            orderId: payment.orderId,
            userId: payment.order.userId,
            amount: payment.order.discountAmount,
            subtotalBase: payment.order.baseSubtotalAmount ?? payment.order.subtotalAmount,
          });
        }

        await tx.order.update({
          where: { id: payment.orderId },
          data: {
            status: OrderStatus.PAID,
            paidAt: new Date(),
            reservationExpiresAt: null,
            statusHistory: {
              create: {
                fromStatus: OrderStatus.PAYMENT_PENDING,
                toStatus: OrderStatus.PAID,
                note: 'paystack_webhook',
              },
            },
          },
        });

        return {
          processed: true,
          orderId: payment.orderId,
          userId: payment.order.userId,
        };
      });
    } catch (err) {
      this.logger.error(
        { err: err instanceof Error ? err.message : String(err), eventId: event.providerEventId },
        'Webhook processing failed; event not marked processed',
      );
      throw err;
    }

    if (
      (postTx.autoRefund || postTx.anomalyRefund) &&
      postTx.providerPaymentId &&
      postTx.refundAmount &&
      postTx.refundCurrency
    ) {
      try {
        await this.provider.refund({
          providerPaymentId: postTx.providerPaymentId,
          amount: postTx.refundAmount,
          currency: postTx.refundCurrency,
          reason: postTx.autoRefund ? 'order_cancelled' : 'duplicate_charge',
        });
      } catch (err) {
        this.logger.error(
          {
            err: err instanceof Error ? err.message : String(err),
            orderId: postTx.orderId,
            providerPaymentId: postTx.providerPaymentId,
          },
          'Auto-refund after webhook anomaly failed',
        );
      }
    }

    return postTx;
  }

  async afterWebhookPaid(result: {
    processed?: boolean;
    duplicate?: boolean;
    orderId?: string;
    userId?: string;
    autoRefund?: boolean;
    anomalyRefund?: boolean;
  }) {
    if (
      result.processed &&
      result.orderId &&
      result.userId &&
      !result.autoRefund &&
      !result.anomalyRefund
    ) {
      await this.jobs.enqueueNotification({
        userId: result.userId,
        type: 'ORDER_PAID',
        title: 'Payment received',
        body: 'Your order payment was successful',
        data: { orderId: result.orderId },
      });
    }
  }

  async adminRefund(
    orderId: string,
    amount: string,
    reason?: string,
    opts?: {
      restock?: boolean;
      actorUserId?: string;
      idempotencyKey?: string;
    },
  ) {
    if (!opts?.idempotencyKey?.trim()) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key header is required for refunds',
      });
    }

    const requestHash = this.idempotency.hashBody({ orderId, amount, reason });
    const begin = await this.idempotency.begin({
      key: opts.idempotencyKey,
      userId: opts.actorUserId ?? 'admin',
      method: 'POST',
      path: `/admin/orders/${orderId}/refunds`,
      requestHash,
    });
    if (begin.kind === 'replay') {
      return begin.responseBody;
    }

    try {
      const payment = await this.prisma.payment.findFirst({
        where: { orderId, status: PaymentStatus.SUCCEEDED },
        orderBy: { createdAt: 'desc' },
        include: { order: { include: { items: true, refunds: true } } },
      });
      if (!payment) {
        throw new NotFoundException({
          code: 'PAYMENT_NOT_FOUND',
          message: 'No succeeded payment for order',
        });
      }

      const refundAmount = toDecimal(amount);
      if (refundAmount.lessThanOrEqualTo(0)) {
        throw new BadRequestException({
          code: 'INVALID_REFUND_AMOUNT',
          message: 'Refund amount must be positive',
        });
      }

      const committed = payment.order.refunds
        .filter((r) => r.status !== 'FAILED')
        .reduce((sum, r) => sum.plus(r.amount), new Decimal(0));
      const remainingSimple = payment.amount.minus(committed);
      if (refundAmount.greaterThan(remainingSimple)) {
        throw new BadRequestException({
          code: 'REFUND_EXCEEDS_REMAINING',
          message: `Refund exceeds remaining refundable amount ${remainingSimple.toFixed(2)}`,
        });
      }

      const pending = await this.prisma.refund.create({
        data: {
          paymentId: payment.id,
          orderId,
          amount: refundAmount,
          currency: payment.currency,
          reason,
          status: 'PENDING',
        },
      });

      const offline = payment.provider === 'cod' || payment.provider === 'invoice';
      let providerResult: {
        providerRefundId: string;
        status: string;
        amount: string;
      };

      if (offline) {
        providerResult = {
          providerRefundId: `offline_${randomUUID()}`,
          status: 'succeeded',
          amount,
        };
      } else {
        try {
          providerResult = await this.provider.refund({
            providerPaymentId: payment.providerPaymentId,
            amount,
            currency: payment.currency,
            reason,
          });
        } catch (err) {
          await this.prisma.refund.update({
            where: { id: pending.id },
            data: { status: 'FAILED' },
          });
          throw err;
        }
      }

      const result = await this.prisma.$transaction(async (tx) => {
        const created = await tx.refund.update({
          where: { id: pending.id },
          data: {
            providerRefundId: providerResult.providerRefundId,
            status: providerResult.status,
          },
        });

        const totalRefunded = committed.plus(refundAmount);
        const fullyRefunded = totalRefunded.greaterThanOrEqualTo(payment.amount);
        const nextStatus = fullyRefunded ? OrderStatus.REFUNDED : OrderStatus.PARTIALLY_REFUNDED;

        if (opts?.restock && fullyRefunded) {
          for (const item of payment.order.items) {
            if (item.variantId) {
              await this.inventory.returnStock(item.variantId, item.quantity, {
                tx,
                orderId,
                actorUserId: opts.actorUserId,
                reason: reason ?? 'refund_restock',
              });
            }
          }
        }

        await tx.order.update({
          where: { id: orderId },
          data: {
            status: nextStatus,
            statusHistory: {
              create: {
                fromStatus: payment.order.status,
                toStatus: nextStatus,
                note: reason ?? 'admin_refund',
                actorUserId: opts?.actorUserId,
              },
            },
          },
        });

        return {
          id: created.id,
          orderId,
          amount: created.amount.toFixed(2),
          currency: created.currency,
          status: created.status,
          providerRefundId: created.providerRefundId,
          orderStatus: nextStatus,
        };
      });

      await this.idempotency.complete(begin.recordId, 201, result);
      return result;
    } catch (err) {
      await this.idempotency.fail(begin.recordId);
      throw err;
    }
  }

  private async ensurePaymentInstructions() {
    const existing = await this.prisma.paymentInstructions.findUnique({
      where: { id: 'default' },
    });
    if (existing) return existing;
    return this.prisma.paymentInstructions.create({
      data: { id: 'default' },
    });
  }

  private toInstructionsView(row: {
    bankName: string;
    accountName: string;
    accountNumber: string;
    bankCode: string | null;
    mobileMoneyProvider: string | null;
    mobileMoneyNumber: string | null;
    mobileMoneyName: string | null;
    instructions: string | null;
    updatedAt: Date;
  }): PaymentInstructionsView {
    return {
      bankName: row.bankName,
      accountName: row.accountName,
      accountNumber: row.accountNumber,
      bankCode: row.bankCode,
      mobileMoneyProvider: row.mobileMoneyProvider,
      mobileMoneyNumber: row.mobileMoneyNumber,
      mobileMoneyName: row.mobileMoneyName,
      instructions: row.instructions,
      updatedAt: row.updatedAt,
    };
  }

  private assertWebhookAmountMatches(
    payment: { amount: Decimal; currency: string; orderId: string },
    eventAmount: string | null,
    eventCurrency: string | null,
  ) {
    if (eventAmount == null || eventCurrency == null) {
      throw new BadRequestException({
        code: 'WEBHOOK_AMOUNT_MISSING',
        message: 'Webhook event missing amount/currency',
      });
    }

    const expected = payment.amount.toFixed(2);
    const got = toDecimal(eventAmount).toFixed(2);
    const currencyOk = eventCurrency.trim().toUpperCase() === payment.currency.trim().toUpperCase();

    if (expected !== got || !currencyOk) {
      this.logger.error(
        {
          orderId: payment.orderId,
          expected,
          got,
          expectedCurrency: payment.currency,
          gotCurrency: eventCurrency,
        },
        'Webhook amount/currency mismatch',
      );
      throw new BadRequestException({
        code: 'WEBHOOK_AMOUNT_MISMATCH',
        message: 'Webhook amount or currency does not match payment record',
      });
    }
  }
}
