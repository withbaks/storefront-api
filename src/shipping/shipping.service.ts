import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CACHE_KEYS, CacheService } from '../common/services/cache.service';
import { PrismaService } from '../database/prisma.service';

const ACTIVE_TTL_SECONDS = 300;

type ActiveShippingRow = {
  id: string;
  name: string;
  description: string | null;
  price: string;
  estimatedDaysMin: number | null;
  estimatedDaysMax: number | null;
  position: number;
};

@Injectable()
export class ShippingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  async listActive() {
    const cached = await this.cache.getJson<ActiveShippingRow[]>(CACHE_KEYS.shippingActive);
    if (cached) return cached;

    const methods = await this.fetchActive();
    await this.cache.setJson(CACHE_KEYS.shippingActive, methods, ACTIVE_TTL_SECONDS);
    return methods;
  }

  /** Admin list including inactive methods. */
  async listAdmin() {
    const methods = await this.prisma.shippingMethod.findMany({
      where: { deletedAt: null },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
    return methods.map((m) => ({
      ...m,
      price: m.price.toFixed(2),
    }));
  }

  async getById(id: string, opts?: { activeOnly?: boolean }) {
    const method = await this.prisma.shippingMethod.findFirst({
      where: {
        id,
        deletedAt: null,
        ...(opts?.activeOnly ? { isActive: true } : {}),
      },
    });
    if (!method) {
      throw new NotFoundException({
        code: 'SHIPPING_METHOD_NOT_FOUND',
        message: 'Shipping method not found',
      });
    }
    return {
      ...method,
      price: method.price.toFixed(2),
    };
  }

  // ── Admin CRUD helpers ───────────────────────────────────────────────────

  async create(data: Prisma.ShippingMethodCreateInput) {
    const method = await this.prisma.shippingMethod.create({ data });
    await this.invalidateActiveCache();
    return method;
  }

  async update(id: string, data: Prisma.ShippingMethodUpdateInput) {
    await this.getById(id);
    const method = await this.prisma.shippingMethod.update({ where: { id }, data });
    await this.invalidateActiveCache();
    return method;
  }

  async softDelete(id: string) {
    await this.getById(id);
    const method = await this.prisma.shippingMethod.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
    await this.invalidateActiveCache();
    return method;
  }

  private async fetchActive(): Promise<ActiveShippingRow[]> {
    const methods = await this.prisma.shippingMethod.findMany({
      where: { isActive: true, deletedAt: null },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        description: true,
        price: true,
        estimatedDaysMin: true,
        estimatedDaysMax: true,
        position: true,
      },
    });

    return methods.map((m) => ({
      ...m,
      price: m.price.toFixed(2),
    }));
  }

  private async invalidateActiveCache(): Promise<void> {
    await this.cache.del(CACHE_KEYS.shippingActive);
  }
}
