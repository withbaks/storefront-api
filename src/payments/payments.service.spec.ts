import { BadRequestException } from '@nestjs/common';
import { OrderStatus, PaymentMethod, PaymentStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { PaymentsService } from './payments.service';

describe('PaymentsService', () => {
  const orderId = 'ord_1';
  const user = { id: 'user_1', email: 'a@b.com', role: 'CUSTOMER' as const };

  function publicish(existing: Record<string, unknown>) {
    return {
      id: existing.id,
      orderId,
      provider: 'paystack',
      providerPaymentId: existing.providerPaymentId ?? 'ref_x',
      amount: existing.amount ?? new Decimal('42.00'),
      currency: 'NGN',
      status: existing.status ?? PaymentStatus.PENDING,
      createdAt: new Date(),
      updatedAt: new Date(),
      rawPayload: existing.rawPayload ?? null,
    };
  }

  function buildService(
    overrides: {
      existingOpen?: Record<string, unknown> | null;
    } = {},
  ) {
    const order = {
      id: orderId,
      orderNumber: 'ORD-1',
      userId: user.id,
      status: OrderStatus.PAYMENT_PENDING,
      paymentMethod: PaymentMethod.PAYSTACK,
      totalAmount: new Decimal('42.00'),
      currency: 'NGN',
      user: { email: user.email },
    };
    const paymentRow = {
      id: 'pay_new',
      orderId,
      provider: 'paystack',
      providerPaymentId: 'ref_1',
      amount: new Decimal('42.00'),
      currency: 'NGN',
      status: PaymentStatus.REQUIRES_ACTION,
      createdAt: new Date(),
      updatedAt: new Date(),
      rawPayload: {
        authorizationUrl: 'https://checkout.paystack.com/x',
        accessCode: 'access',
      },
    };
    const paymentCreate = jest.fn().mockResolvedValue(paymentRow);
    const paymentFindFirst = jest.fn().mockImplementation(() => {
      if (overrides.existingOpen === undefined) return null;
      return overrides.existingOpen;
    });

    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      order: {
        findFirst: jest.fn().mockResolvedValue(order),
        findUnique: jest.fn().mockResolvedValue(order),
        update: jest.fn(),
      },
      payment: {
        findFirst: paymentFindFirst,
        findMany: jest.fn().mockResolvedValue([]),
        create: paymentCreate,
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      processedWebhookEvent: {
        create: jest.fn().mockResolvedValue({}),
      },
      paymentInstructions: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'default',
          bankName: 'Test Bank',
          accountName: 'Store',
          accountNumber: '123',
          bankCode: null,
          mobileMoneyProvider: null,
          mobileMoneyNumber: null,
          mobileMoneyName: null,
          instructions: null,
          updatedAt: new Date(),
        }),
        create: jest.fn(),
        update: jest.fn(),
      },
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      order: {
        findFirst: jest.fn().mockResolvedValue(order),
        findUnique: jest.fn().mockResolvedValue(order),
      },
      payment: {
        findFirst: paymentFindFirst,
        findMany: jest.fn().mockResolvedValue([]),
        create: paymentCreate,
      },
      paymentInstructions: tx.paymentInstructions,
      refund: {
        create: jest.fn(),
        update: jest.fn(),
      },
    };

    const idempotency = {
      hashBody: jest.fn().mockReturnValue('hash'),
      begin: jest.fn().mockResolvedValue({ kind: 'fresh', recordId: 'idem_1' }),
      complete: jest.fn().mockResolvedValue(undefined),
      fail: jest.fn().mockResolvedValue(undefined),
    };
    const provider = {
      providerName: 'paystack',
      createPayment: jest.fn().mockResolvedValue({
        providerPaymentId: 'ref_1',
        clientSecret: null,
        authorizationUrl: 'https://checkout.paystack.com/x',
        accessCode: 'access',
        status: 'REQUIRES_ACTION',
        rawPayload: { authorizationUrl: 'https://checkout.paystack.com/x' },
      }),
      cancelPayment: jest.fn().mockResolvedValue(undefined),
      verifyWebhook: jest.fn(),
      refund: jest.fn().mockResolvedValue({
        providerRefundId: 're_1',
        status: 'succeeded',
        amount: '42.00',
      }),
    };

    const inventory = { sale: jest.fn(), returnStock: jest.fn() };
    const coupons = { redeemOnPaid: jest.fn() };
    const jobs = { enqueueNotification: jest.fn(), enqueueEmail: jest.fn() };
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'FRONTEND_URL') return 'http://localhost:3000';
        if (key === 'INVOICE_RESERVATION_TTL_DAYS') return 7;
        return undefined;
      }),
    };

    const service = new PaymentsService(
      prisma as never,
      inventory as never,
      idempotency as never,
      coupons as never,
      jobs as never,
      config as never,
      provider as never,
    );

    return {
      service,
      prisma,
      tx,
      idempotency,
      provider,
      paymentCreate,
      inventory,
      order,
      paymentRow,
    };
  }

  describe('initiate multi-PI reuse', () => {
    it('reuses an open PENDING payment without creating a new PI', async () => {
      const existing = publicish({
        id: 'pay_open',
        providerPaymentId: 'ref_existing',
        status: PaymentStatus.PENDING,
        amount: new Decimal('42.00'),
      });
      const { service, provider, paymentCreate } = buildService({
        existingOpen: existing,
      });

      const result = await service.initiate(user as never, orderId, 'key-1');

      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({
        reused: true,
        authorizationUrl: null,
        payment: { id: 'pay_open' },
      });
      expect((result.body as { payment: unknown }).payment).not.toHaveProperty('rawPayload');
      expect(provider.createPayment).not.toHaveBeenCalled();
      expect(paymentCreate).not.toHaveBeenCalled();
    });

    it('creates a new payment when none are open', async () => {
      const { service, provider, paymentCreate, tx } = buildService({
        existingOpen: null,
      });
      // First findFirst (open check) null; inside tx findFirst for race null
      tx.payment.findFirst.mockResolvedValue(null);

      const result = await service.initiate(user as never, orderId, 'key-2');

      expect(result.status).toBe(201);
      expect(result.body).toMatchObject({
        reused: false,
        authorizationUrl: 'https://checkout.paystack.com/x',
      });
      expect((result.body as { payment: unknown }).payment).not.toHaveProperty('rawPayload');
      expect(provider.createPayment).toHaveBeenCalledTimes(1);
      expect(paymentCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe('webhook after cancel auto-refund', () => {
    it('auto-refunds when payment succeeds after order CANCELLED', async () => {
      const { service, provider, tx, prisma } = buildService();
      const payment = {
        id: 'pay_1',
        orderId,
        amount: new Decimal('42.00'),
        currency: 'NGN',
        status: PaymentStatus.PENDING,
        providerPaymentId: 'ref_1',
        order: {
          id: orderId,
          status: OrderStatus.CANCELLED,
          userId: user.id,
          items: [],
          discountAmount: new Decimal(0),
          appliedCouponId: null,
          baseSubtotalAmount: new Decimal('42.00'),
          subtotalAmount: new Decimal('42.00'),
        },
      };
      tx.payment.findFirst.mockResolvedValue(payment);
      provider.verifyWebhook.mockResolvedValue({
        providerEventId: 'evt_1',
        eventType: 'charge.success',
        payloadHash: 'h',
        paymentIntentId: 'ref_1',
        orderId,
        amount: '42.00',
        currency: 'NGN',
        outcome: 'succeeded',
      });

      prisma.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));

      const result = await service.handlePaystackWebhook(Buffer.from('{}'), 'sig');

      expect(result).toMatchObject({ autoRefund: true, processed: true });
      expect(provider.refund).toHaveBeenCalledWith(
        expect.objectContaining({
          providerPaymentId: 'ref_1',
        }),
      );
    });

    it('throws on amount mismatch', async () => {
      const { service, provider, tx, prisma } = buildService();
      tx.payment.findFirst.mockResolvedValue({
        id: 'pay_1',
        orderId,
        amount: new Decimal('42.00'),
        currency: 'NGN',
        status: PaymentStatus.PENDING,
        providerPaymentId: 'ref_1',
        order: {
          id: orderId,
          status: OrderStatus.PAYMENT_PENDING,
          userId: user.id,
          items: [],
        },
      });
      provider.verifyWebhook.mockResolvedValue({
        providerEventId: 'evt_2',
        eventType: 'charge.success',
        payloadHash: 'h2',
        paymentIntentId: 'ref_1',
        orderId,
        amount: '40.00',
        currency: 'NGN',
        outcome: 'succeeded',
      });
      prisma.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));

      await expect(service.handlePaystackWebhook(Buffer.from('{}'), 'sig')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });
});
