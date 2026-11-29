import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { Job } from 'bullmq';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { EMAIL_PROVIDER, EmailProvider } from './email/email.provider';
import {
  EMAIL_QUEUE,
  EmailJobPayload,
  MAINTENANCE_QUEUE,
  MaintenanceJobPayload,
  NOTIFICATION_QUEUE,
  NotificationJobPayload,
  ORDER_QUEUE,
  ReservationExpiryJobPayload,
} from './queue.constants';

@Processor(EMAIL_QUEUE)
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(@Inject(EMAIL_PROVIDER) private readonly email: EmailProvider) {
    super();
  }

  async process(job: Job<EmailJobPayload>): Promise<void> {
    try {
      await this.email.send(job.data);
    } catch (err) {
      this.logger.error(
        {
          err: err instanceof Error ? err.message : String(err),
          to: job.data.to,
          template: job.data.template,
        },
        'Email job failed',
      );
      throw err;
    }
  }
}

@Processor(ORDER_QUEUE)
export class OrderProcessor extends WorkerHost {
  private readonly logger = new Logger(OrderProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
  ) {
    super();
  }

  async process(job: Job<ReservationExpiryJobPayload>): Promise<void> {
    if (job.name !== 'expire-reservation') return;

    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: job.data.orderId },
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

    this.logger.log({ orderId: job.data.orderId, cancelled: !!result }, 'Reservation expiry');
  }
}

@Processor(NOTIFICATION_QUEUE)
export class NotificationProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job<NotificationJobPayload>): Promise<void> {
    const data = job.data;
    await this.prisma.notification.create({
      data: {
        userId: data.userId,
        channel: 'IN_APP',
        type: data.type,
        title: data.title,
        body: data.body,
        payload: (data.data ?? undefined) as Prisma.InputJsonValue | undefined,
        status: 'PENDING',
      },
    });
    this.logger.log({ userId: data.userId, type: data.type }, 'Notification created');
  }
}

@Processor(MAINTENANCE_QUEUE)
export class MaintenanceProcessor extends WorkerHost {
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
  ) {
    super();
  }

  async process(job: Job<MaintenanceJobPayload>): Promise<void> {
    if (job.data.kind === 'cleanup' || job.name === 'cleanup') {
      const now = new Date();
      const idempotency = await this.prisma.idempotencyKey.deleteMany({
        where: { expiresAt: { lt: now } },
      });
      const tokens = await this.prisma.refreshToken.deleteMany({
        where: {
          OR: [{ expiresAt: { lt: now } }, { revokedAt: { not: null, lt: now } }],
        },
      });
      this.logger.log(
        { idempotencyDeleted: idempotency.count, refreshDeleted: tokens.count },
        'Cleanup finished',
      );
      return;
    }

    if (job.data.kind === 'low-stock' || job.name === 'low-stock') {
      const low = await this.inventory.listLowStock();
      this.logger.warn(
        { count: low.length, skus: low.slice(0, 20).map((r) => r.sku) },
        'Low stock',
      );
      const admins = await this.prisma.user.findMany({
        where: { role: 'ADMIN', deletedAt: null, status: 'ACTIVE' },
        select: { id: true },
        take: 20,
      });
      for (const admin of admins) {
        await this.prisma.notification.create({
          data: {
            userId: admin.id,
            channel: 'IN_APP',
            type: 'LOW_STOCK',
            title: 'Low stock alert',
            body: `${low.length} variant(s) at or below threshold`,
            payload: { skus: low.slice(0, 50).map((r) => r.sku) },
            status: 'PENDING',
          },
        });
      }
    }
  }
}
