import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, ReviewStatus } from '@prisma/client';
import { CursorPaginationQueryDto, decodeCursor, encodeCursor } from '../common/dto/pagination.dto';
import { PrismaService } from '../database/prisma.service';
import { CreateReviewDto, UpdateReviewDto } from './dto/create-review.dto';

@Injectable()
export class ReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  async listApprovedForProductSlug(slug: string, query: CursorPaginationQueryDto) {
    const product = await this.prisma.product.findFirst({
      where: { slug, deletedAt: null },
      select: { id: true },
    });
    if (!product) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }

    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);
    const rows = await this.prisma.review.findMany({
      where: {
        productId: product.id,
        status: ReviewStatus.APPROVED,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: new Date(cursor.createdAt) } },
                { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        rating: true,
        title: true,
        body: true,
        createdAt: true,
        user: { select: { firstName: true, lastName: true } },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page,
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
      hasMore,
    };
  }

  async createForProductSlug(userId: string, slug: string, dto: CreateReviewDto) {
    const product = await this.prisma.product.findFirst({
      where: { slug, deletedAt: null },
      select: { id: true },
    });
    if (!product) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }

    const delivered = await this.prisma.order.findFirst({
      where: {
        userId,
        status: OrderStatus.DELIVERED,
        items: { some: { productId: product.id } },
      },
      select: { id: true },
    });
    if (!delivered) {
      throw new BadRequestException({
        code: 'REVIEW_REQUIRES_PURCHASE',
        message: 'You can only review products from delivered orders',
      });
    }

    try {
      return await this.prisma.review.create({
        data: {
          userId,
          productId: product.id,
          orderId: delivered.id,
          rating: dto.rating,
          title: dto.title?.trim(),
          body: dto.body?.trim(),
          status: ReviewStatus.PENDING,
        },
      });
    } catch {
      throw new BadRequestException({
        code: 'REVIEW_EXISTS',
        message: 'You have already reviewed this product',
      });
    }
  }

  async updateMine(userId: string, reviewId: string, dto: UpdateReviewDto) {
    const review = await this.requireOwned(userId, reviewId);
    return this.prisma.review.update({
      where: { id: review.id },
      data: {
        ...(dto.rating !== undefined ? { rating: dto.rating } : {}),
        ...(dto.title !== undefined ? { title: dto.title?.trim() || null } : {}),
        ...(dto.body !== undefined ? { body: dto.body?.trim() || null } : {}),
        status: ReviewStatus.PENDING,
      },
    });
  }

  async deleteMine(userId: string, reviewId: string) {
    const review = await this.requireOwned(userId, reviewId);
    await this.prisma.review.delete({ where: { id: review.id } });
  }

  async moderate(reviewId: string, status: ReviewStatus) {
    const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!review) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'Review not found',
      });
    }
    return this.prisma.review.update({
      where: { id: reviewId },
      data: { status },
    });
  }

  private async requireOwned(userId: string, reviewId: string) {
    const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!review) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'Review not found',
      });
    }
    if (review.userId !== userId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'You do not own this review',
      });
    }
    return review;
  }
}
