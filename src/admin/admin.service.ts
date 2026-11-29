import { Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, Prisma, Role, UserStatus } from '@prisma/client';
import { OffsetPaginationQueryDto } from '../common/dto/pagination.dto';
import { toDecimal } from '../common/utils/money';
import { PrismaService } from '../database/prisma.service';
import { AdminProductListQueryDto } from './dto/admin.dto';

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async stats() {
    const [orders, revenue, products, customers, latest] = await Promise.all([
      this.prisma.order.count(),
      this.prisma.order.aggregate({
        where: {
          status: {
            in: [
              OrderStatus.PAID,
              OrderStatus.PROCESSING,
              OrderStatus.SHIPPED,
              OrderStatus.DELIVERED,
            ],
          },
        },
        _sum: { baseTotalAmount: true },
      }),
      this.prisma.product.count({ where: { deletedAt: null } }),
      this.prisma.user.count({
        where: { deletedAt: null, role: Role.CUSTOMER },
      }),
      this.prisma.order.findFirst({
        select: { baseCurrency: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return {
      orders,
      revenuePaidBase: (revenue._sum.baseTotalAmount ?? toDecimal(0)).toFixed(2),
      /** @deprecated use revenuePaidBase — kept for transitional clients */
      revenuePaid: (revenue._sum.baseTotalAmount ?? toDecimal(0)).toFixed(2),
      currency: latest?.baseCurrency ?? 'AED',
      products,
      customers,
    };
  }

  async listProducts(query: AdminProductListQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.ProductWhereInput = { deletedAt: null };
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { slug: { contains: q, mode: 'insensitive' } },
        { variants: { some: { sku: { contains: q, mode: 'insensitive' } } } },
      ];
    }
    const [total, items] = await this.prisma.$transaction([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          variants: true,
          category: { select: { id: true, name: true, slug: true } },
          tags: { select: { tag: { select: { id: true, name: true, slug: true } } } },
        },
      }),
    ]);
    return {
      items: items.map((item) => {
        const { tags, ...rest } = item;
        return { ...rest, tags: tags.map((t) => t.tag) };
      }),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getProduct(id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      include: {
        variants: true,
        images: true,
        category: true,
        tags: { select: { tag: { select: { id: true, name: true, slug: true } } } },
      },
    });
    if (!product) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }
    const { tags, ...rest } = product;
    return { ...rest, tags: tags.map((t) => t.tag) };
  }

  async listVariants(productId: string) {
    await this.getProduct(productId);
    return this.prisma.productVariant.findMany({
      where: { productId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async listCustomers(query: OffsetPaginationQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      role: Role.CUSTOMER,
    };
    const [total, items] = await this.prisma.$transaction([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          status: true,
          emailVerifiedAt: true,
          createdAt: true,
        },
      }),
    ]);
    return { items, page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
  }

  async getCustomer(id: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        status: true,
        emailVerifiedAt: true,
        createdAt: true,
        addresses: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
        },
        _count: { select: { orders: true } },
      },
    });
    if (!user) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer not found',
      });
    }
    return user;
  }

  async setCustomerStatus(id: string, status: UserStatus) {
    await this.getCustomer(id);
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: { status },
        select: {
          id: true,
          email: true,
          status: true,
          role: true,
        },
      });
      if (status === UserStatus.DISABLED) {
        await tx.refreshToken.updateMany({
          where: { userId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      return user;
    });
  }
}
