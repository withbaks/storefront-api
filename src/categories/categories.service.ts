import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CACHE_KEYS, CacheService } from '../common/services/cache.service';
import { slugify } from '../common/utils/slugify';
import { PrismaService } from '../database/prisma.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

const PUBLIC_TTL_SECONDS = 300;

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  async listPublic() {
    const cached = await this.cache.getJson<Awaited<ReturnType<CategoriesService['fetchPublic']>>>(
      CACHE_KEYS.categoriesPublic,
    );
    if (cached) return cached;

    const categories = await this.fetchPublic();
    await this.cache.setJson(CACHE_KEYS.categoriesPublic, categories, PUBLIC_TTL_SECONDS);
    return categories;
  }

  async findBySlug(slug: string) {
    const category = await this.prisma.category.findFirst({
      where: { slug, deletedAt: null },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        parentId: true,
        position: true,
        children: {
          where: { deletedAt: null },
          orderBy: [{ position: 'asc' }, { name: 'asc' }],
          select: {
            id: true,
            name: true,
            slug: true,
            description: true,
            position: true,
          },
        },
      },
    });
    if (!category) {
      throw new NotFoundException({
        code: 'CATEGORY_NOT_FOUND',
        message: 'Category not found',
      });
    }
    return category;
  }

  async create(dto: CreateCategoryDto) {
    const slug = await this.ensureUniqueSlug(dto.slug?.trim() || slugify(dto.name));
    if (dto.parentId) {
      await this.assertCategoryExists(dto.parentId);
    }
    try {
      const category = await this.prisma.category.create({
        data: {
          name: dto.name.trim(),
          slug,
          description: dto.description,
          parentId: dto.parentId,
          position: dto.position ?? 0,
        },
      });
      await this.invalidatePublicCache();
      return category;
    } catch (error) {
      return this.rethrowUnique(error);
    }
  }

  async update(id: string, dto: UpdateCategoryDto) {
    await this.assertCategoryExists(id);
    if (dto.parentId) {
      if (dto.parentId === id) {
        throw new ConflictException({
          code: 'INVALID_PARENT',
          message: 'Category cannot be its own parent',
        });
      }
      await this.assertCategoryExists(dto.parentId);
    }

    const data: Prisma.CategoryUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.position !== undefined) data.position = dto.position;
    if (dto.parentId !== undefined) {
      data.parent = dto.parentId ? { connect: { id: dto.parentId } } : { disconnect: true };
    }
    if (dto.slug !== undefined) {
      data.slug = await this.ensureUniqueSlug(dto.slug.trim(), id);
    }

    try {
      const category = await this.prisma.category.update({ where: { id }, data });
      await this.invalidatePublicCache();
      return category;
    } catch (error) {
      return this.rethrowUnique(error);
    }
  }

  async softDelete(id: string) {
    await this.assertCategoryExists(id);
    const category = await this.prisma.category.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    await this.invalidatePublicCache();
    return category;
  }

  private fetchPublic() {
    return this.prisma.category.findMany({
      where: { deletedAt: null },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        parentId: true,
        position: true,
      },
    });
  }

  private async invalidatePublicCache(): Promise<void> {
    await this.cache.del(CACHE_KEYS.categoriesPublic);
  }

  private async assertCategoryExists(id: string): Promise<void> {
    const found = await this.prisma.category.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!found) {
      throw new NotFoundException({
        code: 'CATEGORY_NOT_FOUND',
        message: 'Category not found',
      });
    }
  }

  private async ensureUniqueSlug(base: string, excludeId?: string): Promise<string> {
    const normalized = slugify(base) || `category-${Date.now()}`;
    let candidate = normalized;
    let i = 2;
    for (;;) {
      const existing = await this.prisma.category.findFirst({
        where: {
          slug: candidate,
          ...(excludeId ? { NOT: { id: excludeId } } : {}),
        },
        select: { id: true },
      });
      if (!existing) return candidate;
      candidate = `${normalized}-${i}`;
      i += 1;
    }
  }

  private rethrowUnique(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        code: 'CATEGORY_SLUG_TAKEN',
        message: 'Category slug already exists',
      });
    }
    throw error;
  }
}
