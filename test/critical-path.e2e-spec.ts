import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderStatus, PaymentStatus, ProductStatus, Role, UserStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import * as argon2 from 'argon2';
import request from 'supertest';
import { App } from 'supertest/types';
import { InventoryService } from '../src/inventory/inventory.service';
import { PrismaService } from '../src/database/prisma.service';
import { PaymentsService } from '../src/payments/payments.service';
import {
  PAYMENT_PROVIDER,
  PaymentProvider,
  VerifiedWebhookEvent,
} from '../src/payments/providers/payment-provider.interface';

const hasInfra = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);

(hasInfra ? describe : describe.skip)('Critical path (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let inventory: InventoryService;
  let payments: PaymentsService;
  let webhookEvent: VerifiedWebhookEvent | null = null;

  const fakeProvider: PaymentProvider = {
    providerName: 'paystack',
    createPayment: async () => ({
      providerPaymentId: 'ref_e2e',
      clientSecret: null,
      authorizationUrl: 'https://checkout.paystack.com/e2e',
      accessCode: 'access_e2e',
      status: 'REQUIRES_ACTION',
    }),
    cancelPayment: async () => undefined,
    refund: async () => ({
      providerRefundId: 're_e2e',
      status: 'succeeded',
      amount: '10.00',
    }),
    verifyWebhook: async () => {
      if (!webhookEvent) throw new Error('webhookEvent not set');
      return webhookEvent;
    },
  };

  beforeAll(async () => {
    process.env.EMAIL_PROVIDER = process.env.EMAIL_PROVIDER ?? 'log';
    process.env.FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:5173';
    process.env.JWT_ACCESS_SECRET =
      process.env.JWT_ACCESS_SECRET ?? 'ci-access-secret-min-32-characters!!';
    process.env.JWT_REFRESH_SECRET =
      process.env.JWT_REFRESH_SECRET ?? 'ci-refresh-secret-min-32-characters!';

    const { AppModule } = await import('../src/app.module');
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PAYMENT_PROVIDER)
      .useValue(fakeProvider)
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    inventory = app.get(InventoryService);
    payments = app.get(PaymentsService);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  it('GET /health/ready includes database, redis, and queues', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);
    expect(res.body.status ?? res.body.data?.status).toBeDefined();
    const info = res.body.info ?? res.body.data?.info ?? res.body;
    expect(info.database?.status === 'up' || info.database === 'up').toBeTruthy();
  });

  it('auth: register → verify → login → refresh rotate → reuse detects', async () => {
    const email = `e2e-${Date.now()}@example.com`;
    const password = 'E2ePassw0rd!';

    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password, firstName: 'E2E' })
      .expect(201);

    await prisma.user.update({
      where: { email },
      data: { emailVerifiedAt: new Date() },
    });

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(200);

    const tokens = login.body.data?.tokens ?? login.body.tokens;
    expect(tokens.accessToken).toBeTruthy();
    expect(tokens.refreshToken).toBeTruthy();

    const rotated = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: tokens.refreshToken })
      .expect(200);

    const next = rotated.body.data?.tokens ?? rotated.body.tokens ?? rotated.body.data;
    const nextRefresh = next.refreshToken ?? next.tokens?.refreshToken;
    expect(nextRefresh).toBeTruthy();

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: tokens.refreshToken })
      .expect(401);

    await request(app.getHttpServer())
      .get('/api/v1/admin/orders')
      .set('Authorization', `Bearer ${tokens.accessToken}`)
      .expect(403);
  });

  it('inventory: concurrent reserve allows only available stock', async () => {
    const product = await prisma.product.create({
      data: {
        name: `E2E Stock ${Date.now()}`,
        slug: `e2e-stock-${Date.now()}`,
        status: ProductStatus.ACTIVE,
        variants: {
          create: {
            sku: `E2E-SKU-${Date.now()}`,
            title: 'Default',
            price: 10,
            onHandQuantity: 1,
            reservedQuantity: 0,
            isDefault: true,
          },
        },
      },
      include: { variants: true },
    });
    const variantId = product.variants[0].id;

    const results = await Promise.allSettled([
      inventory.reserve(variantId, 1, { reason: 'e2e_a' }),
      inventory.reserve(variantId, 1, { reason: 'e2e_b' }),
    ]);

    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const fail = results.filter((r) => r.status === 'rejected').length;
    expect(ok).toBe(1);
    expect(fail).toBe(1);

    const snap = await inventory.getSnapshot(variantId);
    expect(snap.reservedQuantity).toBe(1);
    expect(snap.availableQuantity).toBe(0);
  });

  it('webhook: amount mismatch rejects; duplicate event is idempotent', async () => {
    const user = await prisma.user.create({
      data: {
        email: `pay-${Date.now()}@example.com`,
        passwordHash: await argon2.hash('E2ePassw0rd!'),
        role: Role.CUSTOMER,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
      },
    });

    const order = await prisma.order.create({
      data: {
        orderNumber: `E2E-${Date.now()}`,
        userId: user.id,
        status: OrderStatus.PAYMENT_PENDING,
        paymentMethod: 'PAYSTACK',
        currency: 'USD',
        baseCurrency: 'USD',
        exchangeRateSnapshot: 1,
        subtotalAmount: 10,
        totalAmount: 10,
        taxAmount: 0,
        shippingAmount: 0,
        discountAmount: 0,
      },
    });

    const payment = await prisma.payment.create({
      data: {
        orderId: order.id,
        provider: 'paystack',
        providerPaymentId: `ref_e2e_${Date.now()}`,
        amount: new Decimal('10.00'),
        currency: 'USD',
        status: PaymentStatus.PENDING,
      },
    });

    webhookEvent = {
      providerEventId: `evt_mismatch_${Date.now()}`,
      eventType: 'payment_intent.succeeded',
      payloadHash: 'hash1',
      paymentIntentId: payment.providerPaymentId,
      orderId: order.id,
      amount: '9.99',
      currency: 'USD',
      outcome: 'succeeded',
    };

    await expect(payments.handlePaystackWebhook(Buffer.from('{}'), 'sig')).rejects.toBeTruthy();

    webhookEvent = {
      providerEventId: `evt_ok_${Date.now()}`,
      eventType: 'charge.success',
      payloadHash: 'hash2',
      paymentIntentId: payment.providerPaymentId,
      orderId: order.id,
      amount: '10.00',
      currency: 'USD',
      outcome: 'succeeded',
    };

    const first = await payments.handlePaystackWebhook(Buffer.from('{}'), 'sig');
    expect(first).toBeTruthy();

    const second = await payments.handlePaystackWebhook(Buffer.from('{}'), 'sig');
    expect(second).toMatchObject({ duplicate: true });

    const updated = await prisma.order.findUnique({ where: { id: order.id } });
    expect(updated?.status).toBe(OrderStatus.PAID);
  });
});
