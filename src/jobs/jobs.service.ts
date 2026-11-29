import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Env } from '../config/env.validation';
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

@Injectable()
export class JobsService implements OnModuleInit {
  constructor(
    @InjectQueue(ORDER_QUEUE)
    private readonly orderQueue: Queue<ReservationExpiryJobPayload>,
    @InjectQueue(EMAIL_QUEUE) private readonly emailQueue: Queue<EmailJobPayload>,
    @InjectQueue(NOTIFICATION_QUEUE)
    private readonly notificationQueue: Queue<NotificationJobPayload>,
    @InjectQueue(MAINTENANCE_QUEUE)
    private readonly maintenanceQueue: Queue<MaintenanceJobPayload>,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async onModuleInit(): Promise<void> {
    // Repeatable jobs are registered by the worker process only when ROLE=worker
    // API processes just enqueue ad-hoc work.
  }

  async scheduleReservationExpiry(
    orderId: string,
    opts?: { delayMs?: number },
  ): Promise<void> {
    const delayMinutes = this.config.get('PAYMENT_RESERVATION_TTL_MINUTES', { infer: true });
    const delay = opts?.delayMs ?? delayMinutes * 60_000;
    await this.orderQueue.add(
      'expire-reservation',
      { orderId },
      {
        delay,
        jobId: `expire-${orderId}`,
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
  }

  async enqueueEmail(payload: EmailJobPayload): Promise<void> {
    await this.emailQueue.add('send', payload, {
      removeOnComplete: true,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2_000 },
    });
  }

  async enqueueNotification(payload: NotificationJobPayload): Promise<void> {
    await this.notificationQueue.add('notify', payload, {
      removeOnComplete: true,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_000 },
    });
  }

  async registerMaintenanceSchedules(): Promise<void> {
    await this.maintenanceQueue.add(
      'cleanup',
      { kind: 'cleanup' },
      {
        repeat: { every: 60 * 60_000 },
        jobId: 'maintenance-cleanup',
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );
    await this.maintenanceQueue.add(
      'low-stock',
      { kind: 'low-stock' },
      {
        repeat: { every: 6 * 60 * 60_000 },
        jobId: 'maintenance-low-stock',
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );
  }
}
