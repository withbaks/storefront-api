import { Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { InjectRedis } from '../../jobs/redis.decorator';

@Injectable()
export class CacheService {
  constructor(@InjectRedis() private readonly redis: Redis) {}

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.redis.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  }

  async del(...keys: string[]): Promise<void> {
    if (!keys.length) return;
    await this.redis.del(...keys);
  }

  async delByPrefix(prefix: string): Promise<void> {
    const stream = this.redis.scanStream({ match: `${prefix}*`, count: 100 });
    const pipeline = this.redis.pipeline();
    let pending = 0;
    await new Promise<void>((resolve, reject) => {
      stream.on('data', (keys: string[]) => {
        for (const key of keys) {
          pipeline.del(key);
          pending += 1;
        }
      });
      stream.on('end', async () => {
        if (pending) await pipeline.exec();
        resolve();
      });
      stream.on('error', reject);
    });
  }
}

export const CACHE_KEYS = {
  categoriesPublic: 'cache:categories:public',
  shippingActive: 'cache:shipping:active',
  productSlug: (slug: string) => `cache:product:slug:${slug}`,
  collectionsPublic: 'cache:collections:public',
  collectionSlug: (slug: string) => `cache:collection:slug:${slug}`,
  collectionProducts: (slug: string, suffix: string) =>
    `cache:collection:products:${slug}:${suffix}`,
  blogPublicList: (suffix: string) => `cache:blog:list:${suffix}`,
  blogSlug: (slug: string) => `cache:blog:slug:${slug}`,
} as const;
