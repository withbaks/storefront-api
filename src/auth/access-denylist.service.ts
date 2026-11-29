import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { Env } from '../config/env.validation';
import { InjectRedis } from '../jobs/redis.decorator';
import { ttlToMs } from './utils/token.util';

const PREFIX = 'access-denylist:';

@Injectable()
export class AccessDenylistService {
  constructor(
    @InjectRedis() private readonly redis: Redis,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async revoke(jti: string, ttlSeconds?: number): Promise<void> {
    const ttl =
      ttlSeconds ?? Math.ceil(ttlToMs(this.config.get('JWT_ACCESS_TTL', { infer: true })) / 1000);
    await this.redis.set(`${PREFIX}${jti}`, '1', 'EX', Math.max(ttl, 1));
  }

  async isRevoked(jti: string): Promise<boolean> {
    const v = await this.redis.get(`${PREFIX}${jti}`);
    return v != null;
  }

  /** Revoke all current access tokens for a user by bumping a generation key. */
  async bumpUserGeneration(userId: string): Promise<number> {
    const key = `access-gen:${userId}`;
    const next = await this.redis.incr(key);
    const ttl = Math.ceil(ttlToMs(this.config.get('JWT_ACCESS_TTL', { infer: true })) / 1000);
    await this.redis.expire(key, Math.max(ttl * 2, 60));
    return next;
  }

  async getUserGeneration(userId: string): Promise<number> {
    const v = await this.redis.get(`access-gen:${userId}`);
    return v ? Number(v) : 0;
  }
}
