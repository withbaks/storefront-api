import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class WishlistService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string) {
    const items = await this.prisma.wishlistItem.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            images: {
              orderBy: { position: 'asc' },
              take: 1,
              select: { url: true, alt: true },
            },
          },
        },
      },
    });
    return { items };
  }

  async add(userId: string, productId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, deletedAt: null },
      select: { id: true },
    });
    if (!product) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }

    try {
      await this.prisma.wishlistItem.create({
        data: { userId, productId },
      });
    } catch {
      throw new BadRequestException({
        code: 'WISHLIST_ITEM_EXISTS',
        message: 'Product is already on your wishlist',
      });
    }

    return this.list(userId);
  }

  async remove(userId: string, productId: string) {
    const existing = await this.prisma.wishlistItem.findUnique({
      where: { userId_productId: { userId, productId } },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'WISHLIST_ITEM_NOT_FOUND',
        message: 'Wishlist item not found',
      });
    }
    await this.prisma.wishlistItem.delete({ where: { id: existing.id } });
  }
}
