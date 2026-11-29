import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BlogPostStatus, Prisma } from '@prisma/client';
import { decodeCursor, encodeCursor } from '../common/dto/pagination.dto';
import { CACHE_KEYS, CacheService } from '../common/services/cache.service';
import { slugify } from '../common/utils/slugify';
import { PrismaService } from '../database/prisma.service';
import {
  AdminBlogPostListQueryDto,
  CreateBlogPostDto,
  ListBlogPostsQueryDto,
  UpdateBlogPostDto,
} from './dto/create-blog-post.dto';

const PUBLIC_LIST_TTL_SECONDS = 60;
const PUBLIC_SLUG_TTL_SECONDS = 120;

const blogPostSelect = {
  id: true,
  title: true,
  slug: true,
  bodyHtml: true,
  excerpt: true,
  author: true,
  tags: true,
  status: true,
  publishedAt: true,
  featuredImageUrl: true,
  featuredImageAlt: true,
  seoTitle: true,
  seoDescription: true,
  shopifyArticleId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BlogPostSelect;

const publicListSelect = {
  id: true,
  title: true,
  slug: true,
  excerpt: true,
  author: true,
  tags: true,
  publishedAt: true,
  featuredImageUrl: true,
  featuredImageAlt: true,
  createdAt: true,
} satisfies Prisma.BlogPostSelect;

type BlogPostRow = Prisma.BlogPostGetPayload<{ select: typeof blogPostSelect }>;

@Injectable()
export class BlogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  async listPublic(query: ListBlogPostsQueryDto) {
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const cursor = decodeCursor(query.cursor);
    const tag = query.tag?.trim();
    const cacheKey = CACHE_KEYS.blogPublicList(
      `${limit}:${cursor?.id ?? ''}:${tag ?? ''}`,
    );
    const cached = await this.cache.getJson<{
      items: unknown[];
      nextCursor: string | null;
    }>(cacheKey);
    if (cached) return cached;

    const where: Prisma.BlogPostWhereInput = {
      deletedAt: null,
      status: BlogPostStatus.PUBLISHED,
      publishedAt: { not: null, lte: new Date() },
      ...(tag ? { tags: { has: tag } } : {}),
      ...(cursor
        ? {
            OR: [
              { publishedAt: { lt: new Date(cursor.createdAt) } },
              {
                publishedAt: new Date(cursor.createdAt),
                id: { lt: cursor.id },
              },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.blogPost.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: publicListSelect,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const result = {
      items: page.map((row) => this.mapListItem(row)),
      nextCursor:
        hasMore && last?.publishedAt
          ? encodeCursor(last.id, last.publishedAt)
          : null,
    };
    await this.cache.setJson(cacheKey, result, PUBLIC_LIST_TTL_SECONDS);
    return result;
  }

  async findBySlug(slug: string) {
    const cacheKey = CACHE_KEYS.blogSlug(slug);
    const cached = await this.cache.getJson<ReturnType<BlogService['mapPost']>>(cacheKey);
    if (cached) return cached;

    const post = await this.prisma.blogPost.findFirst({
      where: {
        slug,
        deletedAt: null,
        status: BlogPostStatus.PUBLISHED,
        publishedAt: { not: null, lte: new Date() },
      },
      select: blogPostSelect,
    });
    if (!post) {
      throw new NotFoundException({
        code: 'BLOG_POST_NOT_FOUND',
        message: 'Blog post not found',
      });
    }
    const mapped = this.mapPost(post);
    await this.cache.setJson(cacheKey, mapped, PUBLIC_SLUG_TTL_SECONDS);
    return mapped;
  }

  async listAdmin(query: AdminBlogPostListQueryDto) {
    const page = query.page ?? 1;
    const pageSize = Math.min(Math.max(query.pageSize ?? 20, 1), 100);
    const where: Prisma.BlogPostWhereInput = { deletedAt: null };
    if (query.status) where.status = query.status;
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { slug: { contains: q, mode: 'insensitive' } },
        { author: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [total, items] = await this.prisma.$transaction([
      this.prisma.blogPost.count({ where }),
      this.prisma.blogPost.findMany({
        where,
        orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: blogPostSelect,
      }),
    ]);

    return {
      items: items.map((item) => this.mapPost(item)),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getAdmin(id: string) {
    const post = await this.findAdminRow(id);
    return this.mapPost(post);
  }

  async create(dto: CreateBlogPostDto) {
    const status = dto.status ?? BlogPostStatus.DRAFT;
    const slug = await this.ensureUniqueSlug(dto.slug?.trim() || slugify(dto.title));
    const publishedAt = this.resolvePublishedAt(status, dto.publishedAt);

    try {
      const post = await this.prisma.blogPost.create({
        data: {
          title: dto.title.trim(),
          slug,
          bodyHtml: dto.bodyHtml,
          excerpt: dto.excerpt?.trim() || this.excerptFromHtml(dto.bodyHtml),
          author: dto.author?.trim() || null,
          tags: this.normalizeTags(dto.tags),
          status,
          publishedAt,
          featuredImageUrl: dto.featuredImageUrl ?? null,
          featuredImageAlt: dto.featuredImageAlt?.trim() || null,
          seoTitle: dto.seoTitle?.trim() || null,
          seoDescription: dto.seoDescription?.trim() || null,
        },
        select: blogPostSelect,
      });
      await this.invalidatePublicCache(post.slug);
      return this.mapPost(post);
    } catch (error) {
      return this.rethrowUnique(error);
    }
  }

  async update(id: string, dto: UpdateBlogPostDto) {
    const existing = await this.findAdminRow(id);
    const data: Prisma.BlogPostUpdateInput = {};

    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.bodyHtml !== undefined) data.bodyHtml = dto.bodyHtml;
    if (dto.excerpt !== undefined) {
      data.excerpt = dto.excerpt?.trim() || null;
    } else if (dto.bodyHtml !== undefined && !existing.excerpt) {
      data.excerpt = this.excerptFromHtml(dto.bodyHtml);
    }
    if (dto.author !== undefined) data.author = dto.author?.trim() || null;
    if (dto.tags !== undefined) data.tags = this.normalizeTags(dto.tags);
    if (dto.featuredImageUrl !== undefined) data.featuredImageUrl = dto.featuredImageUrl;
    if (dto.featuredImageAlt !== undefined) {
      data.featuredImageAlt = dto.featuredImageAlt?.trim() || null;
    }
    if (dto.seoTitle !== undefined) data.seoTitle = dto.seoTitle?.trim() || null;
    if (dto.seoDescription !== undefined) {
      data.seoDescription = dto.seoDescription?.trim() || null;
    }
    if (dto.slug !== undefined) {
      data.slug = await this.ensureUniqueSlug(dto.slug.trim(), id);
    }

    if (dto.status !== undefined) data.status = dto.status;
    if (dto.publishedAt !== undefined) {
      data.publishedAt = dto.publishedAt ? new Date(dto.publishedAt) : null;
    } else if (dto.status === BlogPostStatus.PUBLISHED && !existing.publishedAt) {
      data.publishedAt = new Date();
    }

    try {
      const post = await this.prisma.blogPost.update({
        where: { id },
        data,
        select: blogPostSelect,
      });
      await this.invalidatePublicCache(existing.slug, post.slug);
      return this.mapPost(post);
    } catch (error) {
      return this.rethrowUnique(error);
    }
  }

  async softDelete(id: string) {
    const existing = await this.findAdminRow(id);
    await this.prisma.blogPost.update({
      where: { id },
      data: { deletedAt: new Date(), status: BlogPostStatus.DRAFT },
    });
    await this.invalidatePublicCache(existing.slug);
  }

  private async findAdminRow(id: string): Promise<BlogPostRow> {
    const post = await this.prisma.blogPost.findFirst({
      where: { id, deletedAt: null },
      select: blogPostSelect,
    });
    if (!post) {
      throw new NotFoundException({
        code: 'BLOG_POST_NOT_FOUND',
        message: 'Blog post not found',
      });
    }
    return post;
  }

  private mapPost(post: BlogPostRow) {
    return {
      id: post.id,
      title: post.title,
      slug: post.slug,
      bodyHtml: post.bodyHtml,
      excerpt: post.excerpt,
      author: post.author,
      tags: post.tags,
      status: post.status,
      publishedAt: post.publishedAt?.toISOString() ?? null,
      featuredImageUrl: post.featuredImageUrl,
      featuredImageAlt: post.featuredImageAlt,
      seoTitle: post.seoTitle,
      seoDescription: post.seoDescription,
      shopifyArticleId: post.shopifyArticleId,
      createdAt: post.createdAt.toISOString(),
      updatedAt: post.updatedAt.toISOString(),
    };
  }

  private mapListItem(post: Prisma.BlogPostGetPayload<{ select: typeof publicListSelect }>) {
    return {
      id: post.id,
      title: post.title,
      slug: post.slug,
      excerpt: post.excerpt,
      author: post.author,
      tags: post.tags,
      publishedAt: post.publishedAt?.toISOString() ?? null,
      featuredImageUrl: post.featuredImageUrl,
      featuredImageAlt: post.featuredImageAlt,
      createdAt: post.createdAt.toISOString(),
    };
  }

  private resolvePublishedAt(status: BlogPostStatus, publishedAt?: string): Date | null {
    if (status !== BlogPostStatus.PUBLISHED) {
      return publishedAt ? new Date(publishedAt) : null;
    }
    return publishedAt ? new Date(publishedAt) : new Date();
  }

  private normalizeTags(tags?: string[]): string[] {
    if (!tags?.length) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of tags) {
      const tag = raw.trim().toLowerCase();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      result.push(tag.slice(0, 60));
    }
    return result;
  }

  private excerptFromHtml(html: string, maxLen = 280): string {
    const text = html
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length <= maxLen) return text;
    return `${text.slice(0, maxLen - 1).trimEnd()}…`;
  }

  private normalizeSlugInput(base: string): string {
    const trimmed = base.trim().toLowerCase();
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmed) && trimmed.length <= 220) {
      return trimmed;
    }
    return slugify(base).slice(0, 220) || `post-${Date.now()}`;
  }

  private async ensureUniqueSlug(base: string, excludeId?: string): Promise<string> {
    const normalized = this.normalizeSlugInput(base);
    let candidate = normalized;
    let i = 2;
    for (;;) {
      const existing = await this.prisma.blogPost.findFirst({
        where: {
          slug: candidate,
          ...(excludeId ? { NOT: { id: excludeId } } : {}),
        },
        select: { id: true },
      });
      if (!existing) return candidate;
      const suffix = `-${i}`;
      candidate = `${normalized.slice(0, Math.max(1, 220 - suffix.length))}${suffix}`;
      i += 1;
    }
  }

  private async invalidatePublicCache(...slugs: Array<string | undefined>): Promise<void> {
    await this.cache.delByPrefix('cache:blog:list:');
    const keys = slugs.filter(Boolean).map((slug) => CACHE_KEYS.blogSlug(slug!));
    if (keys.length) await this.cache.del(...keys);
  }

  private rethrowUnique(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        code: 'BLOG_POST_SLUG_TAKEN',
        message: 'Blog post slug already exists',
      });
    }
    throw error;
  }
}
