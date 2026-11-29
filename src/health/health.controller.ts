import { Controller, Get, OnModuleDestroy } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { HealthCheck, HealthCheckService } from '@nestjs/terminus';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { Public } from '../common/decorators/roles.decorator';
import { PrismaService } from '../database/prisma.service';
import { InjectRedis } from '../jobs/redis.decorator';
import { EMAIL_QUEUE, ORDER_QUEUE } from '../jobs/queue.constants';

@ApiTags('health')
@Controller('health')
export class HealthController implements OnModuleDestroy {
  private readonly emailQueue: Queue;
  private readonly orderQueue: Queue;

  constructor(
    private readonly health: HealthCheckService,
    private readonly prisma: PrismaService,
    @InjectRedis() private readonly redis: Redis,
  ) {
    this.emailQueue = new Queue(EMAIL_QUEUE, {
      connection: this.redis.duplicate(),
    });
    this.orderQueue = new Queue(ORDER_QUEUE, {
      connection: this.redis.duplicate(),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.emailQueue.close(), this.orderQueue.close()]);
  }

  @Public()
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      async () => {
        await this.prisma.$queryRaw`SELECT 1`;
        return { database: { status: 'up' } };
      },
      async () => {
        const pong = await this.redis.ping();
        if (pong !== 'PONG') {
          throw new Error('Redis ping failed');
        }
        return { redis: { status: 'up' } };
      },
      async () => {
        await Promise.all([this.emailQueue.getJobCounts(), this.orderQueue.getJobCounts()]);
        return { queues: { status: 'up' } };
      },
    ]);
  }
}
