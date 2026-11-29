import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Product search using pg_trgm similarity when available, with ILIKE fallback patterns.
   */
  async searchProductIds(query: string, limit = 50): Promise<string[]> {
    const q = query.trim();
    if (!q) return [];

    try {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM products
        WHERE "deletedAt" IS NULL
          AND status = 'ACTIVE'::"ProductStatus"
          AND (
            name % ${q}
            OR slug % ${q}
            OR similarity(name, ${q}) > 0.2
            OR name ILIKE ${'%' + q + '%'}
            OR slug ILIKE ${'%' + q + '%'}
          )
        ORDER BY GREATEST(similarity(name, ${q}), similarity(slug, ${q})) DESC,
                 "createdAt" DESC
        LIMIT ${limit}
      `;
      return rows.map((r) => r.id);
    } catch {
      return this.searchProductIdsIlike(q, limit);
    }
  }

  async searchProducts(query: string, limit = 20) {
    const ids = await this.searchProductIds(query, limit);
    if (!ids.length) return [];
    return this.prisma.product.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
      },
    });
  }

  async searchProductIdsIlike(query: string, limit = 50): Promise<string[]> {
    const q = query.trim();
    if (!q) return [];
    const pattern = `%${q}%`;

    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id
      FROM products
      WHERE "deletedAt" IS NULL
        AND status = 'ACTIVE'::"ProductStatus"
        AND (
          name ILIKE ${pattern}
          OR slug ILIKE ${pattern}
        )
      ORDER BY "createdAt" DESC
      LIMIT ${limit}
    `;

    return rows.map((r) => r.id);
  }
}
