import { ConflictException, Injectable, PreconditionFailedException } from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

export type IdempotencyBeginResult =
  | { kind: 'replay'; responseCode: number; responseBody: unknown }
  | { kind: 'proceed'; recordId: string };

@Injectable()
export class IdempotencyService {
  private readonly ttlMs = 24 * 60 * 60 * 1000;

  constructor(private readonly prisma: PrismaService) {}

  hashBody(body: unknown): string {
    const normalized = JSON.stringify(body ?? {});
    return createHash('sha256').update(normalized).digest('hex');
  }

  async begin(params: {
    key: string;
    userId: string;
    method: string;
    path: string;
    requestHash: string;
  }): Promise<IdempotencyBeginResult> {
    const key = params.key.trim();
    if (!key) {
      throw new PreconditionFailedException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key header is required',
      });
    }

    const existing = await this.prisma.idempotencyKey.findUnique({
      where: {
        key_userId_method_path: {
          key,
          userId: params.userId,
          method: params.method,
          path: params.path,
        },
      },
    });

    if (existing) {
      if (existing.requestHash !== params.requestHash) {
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_REUSE_MISMATCH',
          message: 'Idempotency key was reused with a different request body',
        });
      }
      if (existing.responseCode != null && existing.responseBody != null) {
        return {
          kind: 'replay',
          responseCode: existing.responseCode,
          responseBody: existing.responseBody,
        };
      }
      if (existing.lockedAt) {
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_IN_FLIGHT',
          message: 'A request with this idempotency key is already in progress',
        });
      }
    }

    const expiresAt = new Date(Date.now() + this.ttlMs);
    try {
      const record = await this.prisma.idempotencyKey.upsert({
        where: {
          key_userId_method_path: {
            key,
            userId: params.userId,
            method: params.method,
            path: params.path,
          },
        },
        create: {
          key,
          userId: params.userId,
          method: params.method,
          path: params.path,
          requestHash: params.requestHash,
          lockedAt: new Date(),
          expiresAt,
        },
        update: {
          lockedAt: new Date(),
          expiresAt,
        },
      });
      return { kind: 'proceed', recordId: record.id };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_IN_FLIGHT',
          message: 'A request with this idempotency key is already in progress',
        });
      }
      throw error;
    }
  }

  async complete(recordId: string, responseCode: number, responseBody: unknown) {
    await this.prisma.idempotencyKey.update({
      where: { id: recordId },
      data: {
        responseCode,
        responseBody: responseBody as Prisma.InputJsonValue,
        lockedAt: null,
      },
    });
  }

  async fail(recordId: string) {
    await this.prisma.idempotencyKey.delete({ where: { id: recordId } }).catch(() => undefined);
  }
}
