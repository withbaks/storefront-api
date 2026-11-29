import { NotFoundException } from '@nestjs/common';
import { BlogPostStatus } from '@prisma/client';
import { BlogService } from './blog.service';

describe('BlogService', () => {
  const prisma = {
    blogPost: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  const cache = {
    getJson: jest.fn(),
    setJson: jest.fn(),
    del: jest.fn(),
    delByPrefix: jest.fn(),
  };

  let service: BlogService;

  beforeEach(() => {
    jest.clearAllMocks();
    cache.getJson.mockResolvedValue(null);
    service = new BlogService(prisma as never, cache as never);
  });

  describe('listPublic', () => {
    it('returns cursor page of published posts', async () => {
      const publishedAt = new Date('2026-02-25T19:17:27Z');
      prisma.blogPost.findMany.mockResolvedValue([
        {
          id: 'p1',
          title: 'What is AI?',
          slug: 'what-is-ai',
          excerpt: 'AI is…',
          author: 'Margaret Ommi',
          tags: ['ai'],
          publishedAt,
          featuredImageUrl: null,
          featuredImageAlt: null,
          createdAt: publishedAt,
        },
      ]);

      const result = await service.listPublic({ limit: 20 });

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        id: 'p1',
        slug: 'what-is-ai',
        publishedAt: publishedAt.toISOString(),
      });
      expect(result.nextCursor).toBeNull();
      expect(cache.setJson).toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('creates a draft and derives excerpt from HTML', async () => {
      prisma.blogPost.findFirst.mockResolvedValue(null);
      prisma.blogPost.create.mockResolvedValue({
        id: 'new1',
        title: 'Hello',
        slug: 'hello',
        bodyHtml: '<p>Hello world from the blog.</p>',
        excerpt: 'Hello world from the blog.',
        author: null,
        tags: [],
        status: BlogPostStatus.DRAFT,
        publishedAt: null,
        featuredImageUrl: null,
        featuredImageAlt: null,
        seoTitle: null,
        seoDescription: null,
        shopifyArticleId: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      });

      const result = await service.create({
        title: 'Hello',
        bodyHtml: '<p>Hello world from the blog.</p>',
      });

      expect(prisma.blogPost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            slug: 'hello',
            status: BlogPostStatus.DRAFT,
            excerpt: 'Hello world from the blog.',
          }),
        }),
      );
      expect(result.slug).toBe('hello');
      expect(cache.delByPrefix).toHaveBeenCalledWith('cache:blog:list:');
    });

    it('sets publishedAt when creating as published', async () => {
      prisma.blogPost.findFirst.mockResolvedValue(null);
      prisma.blogPost.create.mockImplementation(async ({ data }) => ({
        id: 'pub1',
        ...data,
        tags: data.tags ?? [],
        featuredImageUrl: null,
        featuredImageAlt: null,
        seoTitle: null,
        seoDescription: null,
        shopifyArticleId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      await service.create({
        title: 'Live post',
        bodyHtml: '<p>Live</p>',
        status: BlogPostStatus.PUBLISHED,
      });

      expect(prisma.blogPost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: BlogPostStatus.PUBLISHED,
            publishedAt: expect.any(Date),
          }),
        }),
      );
    });
  });

  describe('findBySlug', () => {
    it('throws when missing', async () => {
      prisma.blogPost.findFirst.mockResolvedValue(null);
      await expect(service.findBySlug('missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('update', () => {
    it('auto-suffixes slug when taken and publishes with publishedAt', async () => {
      const existing = {
        id: 'p1',
        title: 'A',
        slug: 'a',
        bodyHtml: '<p>a</p>',
        excerpt: null,
        author: null,
        tags: [],
        status: BlogPostStatus.DRAFT,
        publishedAt: null,
        featuredImageUrl: null,
        featuredImageAlt: null,
        seoTitle: null,
        seoDescription: null,
        shopifyArticleId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      prisma.blogPost.findFirst
        .mockResolvedValueOnce(existing) // findAdminRow
        .mockResolvedValueOnce({ id: 'other' }) // slug taken
        .mockResolvedValueOnce(null); // slug-2 free
      prisma.blogPost.update.mockResolvedValue({
        ...existing,
        slug: 'taken-2',
        status: BlogPostStatus.PUBLISHED,
        publishedAt: new Date('2026-03-01T00:00:00Z'),
        updatedAt: new Date('2026-03-01T00:00:00Z'),
      });

      const result = await service.update('p1', {
        slug: 'taken',
        status: BlogPostStatus.PUBLISHED,
      });

      expect(prisma.blogPost.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            slug: 'taken-2',
            status: BlogPostStatus.PUBLISHED,
            publishedAt: expect.any(Date),
          }),
        }),
      );
      expect(result.slug).toBe('taken-2');
    });
  });

  describe('softDelete', () => {
    it('throws when missing', async () => {
      prisma.blogPost.findFirst.mockResolvedValue(null);
      await expect(service.softDelete('missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
