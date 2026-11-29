import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CollectionMembershipKind,
  CollectionRuleColumn,
  CollectionRuleRelation,
  CollectionSortOrder,
  CollectionStatus,
  Prisma,
  ProductStatus,
  VariantStatus,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { decodeCursor, encodeCursor } from '../common/dto/pagination.dto';
import { CACHE_KEYS, CacheService } from '../common/services/cache.service';
import { slugify } from '../common/utils/slugify';
import { CurrencyService } from '../currency/currency.service';
import { PrismaService } from '../database/prisma.service';
import { MediaService } from '../media/media.service';
import { StorageService } from '../storage/storage.service';
import {
  AttachCollectionImageDto,
  CollectionMembershipInputDto,
  CollectionRuleInputDto,
  ReplaceCollectionProductsDto,
  ReplaceCollectionRulesDto,
} from './dto/collection-rules.dto';
import { CreateCollectionDto } from './dto/create-collection.dto';
import {
  AdminCollectionListQueryDto,
  AdminCollectionProductsQueryDto,
  ListCollectionProductsQueryDto,
  ListCollectionsQueryDto,
} from './dto/list-collections.dto';
import { UpdateCollectionDto } from './dto/update-collection.dto';

const PUBLIC_TTL_SECONDS = 120;

const NUMERIC_COLUMNS = new Set<CollectionRuleColumn>([
  CollectionRuleColumn.PRICE,
  CollectionRuleColumn.COMPARE_AT_PRICE,
  CollectionRuleColumn.INVENTORY_STOCK,
]);

const NUMERIC_RELATIONS = new Set<CollectionRuleRelation>([
  CollectionRuleRelation.EQUALS,
  CollectionRuleRelation.NOT_EQUALS,
  CollectionRuleRelation.GREATER_THAN,
  CollectionRuleRelation.LESS_THAN,
]);

const STRING_RELATIONS = new Set<CollectionRuleRelation>([
  CollectionRuleRelation.EQUALS,
  CollectionRuleRelation.NOT_EQUALS,
  CollectionRuleRelation.CONTAINS,
  CollectionRuleRelation.NOT_CONTAINS,
  CollectionRuleRelation.STARTS_WITH,
  CollectionRuleRelation.ENDS_WITH,
]);

const collectionSelect = {
  id: true,
  title: true,
  slug: true,
  description: true,
  status: true,
  imageStorageKey: true,
  imageUrl: true,
  imageAlt: true,
  imageMediaId: true,
  disjunctive: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CollectionSelect;

type CollectionRow = Prisma.CollectionGetPayload<{ select: typeof collectionSelect }>;

const memberProductSelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  status: true,
  categoryId: true,
  seoTitle: true,
  seoDescription: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true, slug: true } },
  tags: { select: { tag: { select: { id: true, name: true, slug: true } } } },
  images: {
    orderBy: { position: 'asc' as const },
    select: {
      id: true,
      url: true,
      storageKey: true,
      alt: true,
      position: true,
      variantId: true,
      width: true,
      height: true,
    },
  },
  variants: {
    where: { status: VariantStatus.ACTIVE },
    orderBy: [{ isDefault: 'desc' as const }, { createdAt: 'asc' as const }],
    select: {
      id: true,
      sku: true,
      title: true,
      price: true,
      compareAtPrice: true,
      onHandQuantity: true,
      reservedQuantity: true,
      isDefault: true,
      status: true,
      weightGrams: true,
    },
  },
} satisfies Prisma.ProductSelect;

type MemberProduct = Prisma.ProductGetPayload<{ select: typeof memberProductSelect }>;

@Injectable()
export class CollectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly storage: StorageService,
    private readonly media: MediaService,
    private readonly currency: CurrencyService,
  ) {}

  async listPublic(query: ListCollectionsQueryDto) {
    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);
    const cachedKey = CACHE_KEYS.collectionsPublic;
    if (!cursor) {
      const cached = await this.cache.getJson<{
        items: Awaited<ReturnType<CollectionsService['mapCollection']>>[];
        nextCursor: string | null;
        hasMore: boolean;
      }>(`${cachedKey}:page1:${limit}`);
      if (cached) return cached;
    }

    const items = await this.prisma.collection.findMany({
      where: {
        deletedAt: null,
        status: CollectionStatus.ACTIVE,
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
      select: collectionSelect,
    });

    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const last = page[page.length - 1];
    const result = {
      items: await Promise.all(page.map((c) => this.mapCollection(c))),
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
      hasMore,
    };
    if (!cursor) {
      await this.cache.setJson(`${cachedKey}:page1:${limit}`, result, PUBLIC_TTL_SECONDS);
    }
    return result;
  }

  async findBySlug(slug: string) {
    const cacheKey = CACHE_KEYS.collectionSlug(slug);
    const cached =
      await this.cache.getJson<Awaited<ReturnType<CollectionsService['mapCollection']>>>(cacheKey);
    if (cached) return cached;

    const collection = await this.prisma.collection.findFirst({
      where: { slug, deletedAt: null, status: CollectionStatus.ACTIVE },
      select: collectionSelect,
    });
    if (!collection) {
      throw new NotFoundException({
        code: 'COLLECTION_NOT_FOUND',
        message: 'Collection not found',
      });
    }
    const mapped = await this.mapCollection(collection);
    await this.cache.setJson(cacheKey, mapped, PUBLIC_TTL_SECONDS);
    return mapped;
  }

  async listProductsBySlug(slug: string, query: ListCollectionProductsQueryDto, displayCurrency?: string) {
    const collection = await this.prisma.collection.findFirst({
      where: { slug, deletedAt: null, status: CollectionStatus.ACTIVE },
      select: {
        id: true,
        slug: true,
        sortOrder: true,
        disjunctive: true,
      },
    });
    if (!collection) {
      throw new NotFoundException({
        code: 'COLLECTION_NOT_FOUND',
        message: 'Collection not found',
      });
    }

    const currency = this.currency.resolveDisplayCurrency(
      query.currency ?? displayCurrency,
    );
    const limit = query.limit ?? 20;
    const sort = query.sort ?? this.sortOrderToQuery(collection.sortOrder);

    const memberIds = await this.resolveMemberIds(collection.id, {
      publicOnly: true,
    });

    return this.paginateMembers(memberIds, {
      limit,
      cursor: decodeCursor(query.cursor),
      sort,
      currency,
      includePositions: collection.sortOrder === CollectionSortOrder.MANUAL,
      collectionId: collection.id,
    });
  }

  async listAdmin(query: AdminCollectionListQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.CollectionWhereInput = { deletedAt: null };
    if (query.status) where.status = query.status;
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { slug: { contains: q, mode: 'insensitive' } },
      ];
    }
    const [total, items] = await this.prisma.$transaction([
      this.prisma.collection.count({ where }),
      this.prisma.collection.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          ...collectionSelect,
          _count: { select: { rules: true, products: true } },
        },
      }),
    ]);
    return {
      items: await Promise.all(
        items.map(async (item) => {
          const { _count, ...rest } = item;
          const mapped = await this.mapCollection(rest);
          return {
            ...mapped,
            ruleCount: _count.rules,
            membershipCount: _count.products,
          };
        }),
      ),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getAdmin(id: string) {
    const collection = await this.prisma.collection.findFirst({
      where: { id, deletedAt: null },
      select: {
        ...collectionSelect,
        rules: {
          orderBy: { position: 'asc' },
          select: {
            id: true,
            column: true,
            relation: true,
            condition: true,
            position: true,
          },
        },
        products: {
          orderBy: [{ kind: 'asc' }, { position: 'asc' }],
          select: {
            id: true,
            productId: true,
            kind: true,
            position: true,
            product: {
              select: {
                id: true,
                name: true,
                slug: true,
                status: true,
                images: {
                  orderBy: { position: 'asc' },
                  take: 1,
                  select: { id: true, url: true, alt: true },
                },
              },
            },
          },
        },
      },
    });
    if (!collection) {
      throw new NotFoundException({
        code: 'COLLECTION_NOT_FOUND',
        message: 'Collection not found',
      });
    }

    const memberIds = await this.resolveMemberIds(id, { publicOnly: false });
    const mapped = await this.mapCollection(collection);
    return {
      ...mapped,
      rules: collection.rules,
      products: collection.products,
      resolvedCount: memberIds.length,
    };
  }

  async create(dto: CreateCollectionDto) {
    const slug = await this.ensureUniqueSlug(dto.slug?.trim() || slugify(dto.title));
    try {
      const collection = await this.prisma.collection.create({
        data: {
          title: dto.title.trim(),
          slug,
          description: dto.description,
          status: dto.status ?? CollectionStatus.DRAFT,
          sortOrder: dto.sortOrder ?? CollectionSortOrder.MANUAL,
        },
        select: collectionSelect,
      });
      await this.invalidateCaches();
      return this.mapCollection(collection);
    } catch (error) {
      return this.rethrowUnique(error);
    }
  }

  async update(id: string, dto: UpdateCollectionDto) {
    await this.assertExists(id);
    const data: Prisma.CollectionUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.disjunctive !== undefined) data.disjunctive = dto.disjunctive;
    if (dto.slug !== undefined) {
      data.slug = await this.ensureUniqueSlug(dto.slug.trim(), id);
    }

    try {
      const collection = await this.prisma.collection.update({
        where: { id },
        data,
        select: collectionSelect,
      });
      await this.invalidateCaches(collection.slug);
      return this.mapCollection(collection);
    } catch (error) {
      return this.rethrowUnique(error);
    }
  }

  async softDelete(id: string) {
    const existing = await this.assertExists(id);
    await this.prisma.collection.update({
      where: { id },
      data: { deletedAt: new Date(), status: CollectionStatus.ARCHIVED },
    });
    await this.invalidateCaches(existing.slug);
  }

  async replaceRules(id: string, dto: ReplaceCollectionRulesDto) {
    await this.assertExists(id);
    for (const rule of dto.rules) {
      this.validateRule(rule);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.collectionRule.deleteMany({ where: { collectionId: id } });
      if (dto.rules.length) {
        await tx.collectionRule.createMany({
          data: dto.rules.map((rule, index) => ({
            collectionId: id,
            column: rule.column,
            relation: rule.relation,
            condition: rule.condition.trim(),
            position: rule.position ?? index,
          })),
        });
      }
      if (dto.disjunctive !== undefined) {
        await tx.collection.update({
          where: { id },
          data: { disjunctive: dto.disjunctive },
        });
      }
    });

    return this.getAdmin(id);
  }

  async replaceProducts(id: string, dto: ReplaceCollectionProductsDto) {
    await this.assertExists(id);
    this.validateMemberships(dto.products);

    const productIds = [...new Set(dto.products.map((p) => p.productId))];
    if (productIds.length) {
      const found = await this.prisma.product.findMany({
        where: { id: { in: productIds }, deletedAt: null },
        select: { id: true },
      });
      if (found.length !== productIds.length) {
        throw new NotFoundException({
          code: 'PRODUCT_NOT_FOUND',
          message: 'One or more products were not found',
        });
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.collectionProduct.deleteMany({ where: { collectionId: id } });
      if (dto.products.length) {
        await tx.collectionProduct.createMany({
          data: dto.products.map((row, index) => ({
            collectionId: id,
            productId: row.productId,
            kind: row.kind,
            position: row.position ?? index,
          })),
        });
      }
    });

    return this.getAdmin(id);
  }

  async attachImage(id: string, dto: AttachCollectionImageDto) {
    await this.assertExists(id);
    const resolved = await this.media.resolveForAttach({
      mediaId: dto.mediaId,
      storageKey: dto.storageKey,
      url: dto.url,
      alt: dto.alt,
      assertLegacyPrefix: 'collections',
    });
    const collection = await this.prisma.collection.update({
      where: { id },
      data: {
        imageStorageKey: resolved.storageKey,
        imageUrl: resolved.url,
        imageAlt: resolved.alt,
        imageMediaId: resolved.mediaId,
      },
      select: collectionSelect,
    });
    await this.invalidateCaches(collection.slug);
    return this.mapCollection(collection);
  }

  async clearImage(id: string) {
    const existing = await this.assertExists(id);
    // Detach only — keep library assets. Delete orphaned legacy storage when not linked.
    if (existing.imageStorageKey && !existing.imageMediaId) {
      try {
        await this.storage.deleteObject(existing.imageStorageKey);
      } catch {
        // ignore storage delete failures; clear DB anyway
      }
    }
    const collection = await this.prisma.collection.update({
      where: { id },
      data: {
        imageStorageKey: null,
        imageUrl: null,
        imageAlt: null,
        imageMediaId: null,
      },
      select: collectionSelect,
    });
    await this.invalidateCaches(collection.slug);
    return this.mapCollection(collection);
  }

  async listAdminProducts(id: string, query: AdminCollectionProductsQueryDto) {
    await this.assertExists(id);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const memberIds = await this.resolveMemberIds(id, {
      publicOnly: false,
      statusFilter: query.status,
      q: query.q,
    });

    const total = memberIds.length;
    const pageIds = memberIds.slice((page - 1) * pageSize, page * pageSize);
    if (!pageIds.length) {
      return { items: [], page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
    }

    const products = await this.prisma.product.findMany({
      where: { id: { in: pageIds } },
      select: memberProductSelect,
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    const items = await Promise.all(
      pageIds
        .map((pid) => byId.get(pid))
        .filter((p): p is MemberProduct => Boolean(p))
        .map((p) => this.mapMemberProduct(p)),
    );

    return {
      items,
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** Exported for unit tests. */
  validateRule(rule: CollectionRuleInputDto): void {
    const { column, relation, condition } = rule;
    if (!condition.trim()) {
      throw new BadRequestException({
        code: 'INVALID_COLLECTION_RULE',
        message: 'Rule condition is required',
      });
    }

    if (NUMERIC_COLUMNS.has(column)) {
      if (!NUMERIC_RELATIONS.has(relation)) {
        throw new BadRequestException({
          code: 'INVALID_COLLECTION_RULE',
          message: `Relation ${relation} is not valid for ${column}`,
        });
      }
      if (Number.isNaN(Number(condition))) {
        throw new BadRequestException({
          code: 'INVALID_COLLECTION_RULE',
          message: `Condition for ${column} must be numeric`,
        });
      }
      return;
    }

    if (column === CollectionRuleColumn.STATUS) {
      if (
        relation !== CollectionRuleRelation.EQUALS &&
        relation !== CollectionRuleRelation.NOT_EQUALS
      ) {
        throw new BadRequestException({
          code: 'INVALID_COLLECTION_RULE',
          message: 'STATUS only supports EQUALS / NOT_EQUALS',
        });
      }
      if (!Object.values(ProductStatus).includes(condition.trim() as ProductStatus)) {
        throw new BadRequestException({
          code: 'INVALID_COLLECTION_RULE',
          message: 'STATUS condition must be DRAFT, ACTIVE, or ARCHIVED',
        });
      }
      return;
    }

    if (!STRING_RELATIONS.has(relation)) {
      throw new BadRequestException({
        code: 'INVALID_COLLECTION_RULE',
        message: `Relation ${relation} is not valid for ${column}`,
      });
    }
  }

  /** Exported for unit tests — resolve membership IDs. */
  async resolveMemberIds(
    collectionId: string,
    opts: {
      publicOnly: boolean;
      statusFilter?: ProductStatus[];
      q?: string;
    },
  ): Promise<string[]> {
    const collection = await this.prisma.collection.findFirst({
      where: { id: collectionId, deletedAt: null },
      select: {
        disjunctive: true,
        rules: {
          orderBy: { position: 'asc' },
          select: { column: true, relation: true, condition: true },
        },
        products: {
          select: { productId: true, kind: true, position: true },
        },
      },
    });
    if (!collection) return [];

    const includes = collection.products
      .filter((p) => p.kind === CollectionMembershipKind.INCLUDE)
      .sort((a, b) => a.position - b.position);
    const excludeIds = new Set(
      collection.products
        .filter((p) => p.kind === CollectionMembershipKind.EXCLUDE)
        .map((p) => p.productId),
    );

    let matchedIds: string[] = [];
    if (collection.rules.length) {
      const ruleWheres = await Promise.all(
        collection.rules.map((rule) => this.ruleToWhere(rule)),
      );
      const baseWhere: Prisma.ProductWhereInput = {
        deletedAt: null,
        ...(opts.publicOnly ? { status: ProductStatus.ACTIVE } : {}),
        ...(collection.disjunctive ? { OR: ruleWheres } : { AND: ruleWheres }),
      };
      const matched = await this.prisma.product.findMany({
        where: baseWhere,
        select: { id: true },
      });
      matchedIds = matched.map((m) => m.id);
    }

    const includeIds = includes.map((i) => i.productId);
    const union = new Set<string>([...matchedIds, ...includeIds]);
    for (const id of excludeIds) union.delete(id);

    let ids = [...union];

    // Preserve MANUAL include order first, then remaining by createdAt desc
    if (includes.length) {
      const positionMap = new Map(includes.map((i, idx) => [i.productId, idx]));
      const orderedIncludes = includeIds.filter((id) => union.has(id));
      const rest = ids.filter((id) => !positionMap.has(id));
      ids = [...orderedIncludes, ...rest];
    }

    if (opts.statusFilter?.length || opts.q?.trim() || (!opts.publicOnly && collection.rules.length === 0)) {
      const filterWhere: Prisma.ProductWhereInput = {
        id: { in: ids.length ? ids : ['__none__'] },
        deletedAt: null,
        ...(opts.publicOnly ? { status: ProductStatus.ACTIVE } : {}),
        ...(opts.statusFilter?.length ? { status: { in: opts.statusFilter } } : {}),
        ...(opts.q?.trim()
          ? {
              OR: [
                { name: { contains: opts.q.trim(), mode: 'insensitive' } },
                { slug: { contains: opts.q.trim(), mode: 'insensitive' } },
              ],
            }
          : {}),
      };
      const filtered = await this.prisma.product.findMany({
        where: filterWhere,
        select: { id: true, createdAt: true },
      });
      const allowed = new Set(filtered.map((f) => f.id));
      ids = ids.filter((id) => allowed.has(id));
    } else if (opts.publicOnly) {
      const active = await this.prisma.product.findMany({
        where: {
          id: { in: ids.length ? ids : ['__none__'] },
          deletedAt: null,
          status: ProductStatus.ACTIVE,
        },
        select: { id: true },
      });
      const allowed = new Set(active.map((a) => a.id));
      ids = ids.filter((id) => allowed.has(id));
    }

    return ids;
  }

  private async ruleToWhere(rule: {
    column: CollectionRuleColumn;
    relation: CollectionRuleRelation;
    condition: string;
  }): Promise<Prisma.ProductWhereInput> {
    const value = rule.condition.trim();

    switch (rule.column) {
      case CollectionRuleColumn.TITLE: {
        const filter = this.stringFilter(rule.relation, value);
        if (
          rule.relation === CollectionRuleRelation.NOT_EQUALS ||
          rule.relation === CollectionRuleRelation.NOT_CONTAINS
        ) {
          return { NOT: { name: filter } };
        }
        return { name: filter };
      }

      case CollectionRuleColumn.STATUS:
        return rule.relation === CollectionRuleRelation.NOT_EQUALS
          ? { status: { not: value as ProductStatus } }
          : { status: value as ProductStatus };

      case CollectionRuleColumn.CATEGORY: {
        const category = await this.prisma.category.findFirst({
          where: {
            deletedAt: null,
            OR: [{ id: value }, { slug: value }],
          },
          select: { id: true },
        });
        const categoryId = category?.id ?? '__none__';
        return rule.relation === CollectionRuleRelation.NOT_EQUALS
          ? { OR: [{ categoryId: { not: categoryId } }, { categoryId: null }] }
          : { categoryId };
      }

      case CollectionRuleColumn.TAG: {
        const tag = await this.prisma.tag.findFirst({
          where: {
            OR: [
              { id: value },
              { slug: value },
              { name: { equals: value, mode: 'insensitive' } },
            ],
          },
          select: { id: true },
        });
        const tagFilter = tag
          ? { tags: { some: { tagId: tag.id } } }
          : { tags: { some: { tagId: '__none__' } } };
        if (
          rule.relation === CollectionRuleRelation.NOT_EQUALS ||
          rule.relation === CollectionRuleRelation.NOT_CONTAINS
        ) {
          return { NOT: tagFilter };
        }
        if (rule.relation === CollectionRuleRelation.CONTAINS && !tag) {
          // fallback: match tag name contains
          return {
            tags: {
              some: {
                tag: { name: { contains: value, mode: 'insensitive' } },
              },
            },
          };
        }
        return tagFilter;
      }

      case CollectionRuleColumn.PRICE:
        return {
          variants: {
            some: {
              status: VariantStatus.ACTIVE,
              price: this.numericFilter(rule.relation, value),
            },
          },
        };

      case CollectionRuleColumn.COMPARE_AT_PRICE:
        return {
          variants: {
            some: {
              status: VariantStatus.ACTIVE,
              compareAtPrice: this.numericFilter(rule.relation, value),
            },
          },
        };

      case CollectionRuleColumn.INVENTORY_STOCK:
        return {
          variants: {
            some: {
              status: VariantStatus.ACTIVE,
              onHandQuantity: this.numericFilterInt(rule.relation, value),
            },
          },
        };

      default:
        return {};
    }
  }

  private stringFilter(
    relation: CollectionRuleRelation,
    value: string,
  ): Prisma.StringFilter {
    switch (relation) {
      case CollectionRuleRelation.EQUALS:
      case CollectionRuleRelation.NOT_EQUALS:
        return { equals: value, mode: 'insensitive' };
      case CollectionRuleRelation.CONTAINS:
      case CollectionRuleRelation.NOT_CONTAINS:
        return { contains: value, mode: 'insensitive' };
      case CollectionRuleRelation.STARTS_WITH:
        return { startsWith: value, mode: 'insensitive' };
      case CollectionRuleRelation.ENDS_WITH:
        return { endsWith: value, mode: 'insensitive' };
      default:
        return { equals: value, mode: 'insensitive' };
    }
  }

  private numericFilter(
    relation: CollectionRuleRelation,
    value: string,
  ): Prisma.DecimalFilter {
    const num = new Decimal(value);
    switch (relation) {
      case CollectionRuleRelation.EQUALS:
        return { equals: num };
      case CollectionRuleRelation.NOT_EQUALS:
        return { not: num };
      case CollectionRuleRelation.GREATER_THAN:
        return { gt: num };
      case CollectionRuleRelation.LESS_THAN:
        return { lt: num };
      default:
        return { equals: num };
    }
  }

  private numericFilterInt(
    relation: CollectionRuleRelation,
    value: string,
  ): Prisma.IntFilter {
    const num = Math.trunc(Number(value));
    switch (relation) {
      case CollectionRuleRelation.EQUALS:
        return { equals: num };
      case CollectionRuleRelation.NOT_EQUALS:
        return { not: num };
      case CollectionRuleRelation.GREATER_THAN:
        return { gt: num };
      case CollectionRuleRelation.LESS_THAN:
        return { lt: num };
      default:
        return { equals: num };
    }
  }

  private validateMemberships(products: CollectionMembershipInputDto[]): void {
    const seen = new Set<string>();
    for (const row of products) {
      if (seen.has(row.productId)) {
        throw new BadRequestException({
          code: 'INVALID_COLLECTION_MEMBERSHIP',
          message: `Duplicate product membership for ${row.productId}`,
        });
      }
      seen.add(row.productId);
    }
  }

  private async paginateMembers(
    memberIds: string[],
    opts: {
      limit: number;
      cursor: ReturnType<typeof decodeCursor>;
      sort: string;
      currency: string;
      includePositions: boolean;
      collectionId: string;
    },
  ) {
    if (!memberIds.length) {
      return {
        items: [],
        nextCursor: null,
        hasMore: false,
        currency: opts.currency,
        baseCurrency: this.currency.getBaseCurrency(),
        exchangeRate: this.currency.getRate(opts.currency).toFixed(6),
      };
    }

    let orderedIds = memberIds;

    if (opts.sort === 'name') {
      const rows = await this.prisma.product.findMany({
        where: { id: { in: memberIds } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      orderedIds = rows.map((r) => r.id);
    } else if (opts.sort === 'newest') {
      const rows = await this.prisma.product.findMany({
        where: { id: { in: memberIds } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      orderedIds = rows.map((r) => r.id);
    } else if (opts.sort === 'price_asc' || opts.sort === 'price_desc') {
      const dir = opts.sort === 'price_asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT p.id
        FROM products p
        LEFT JOIN LATERAL (
          SELECT MIN(pv.price) AS min_price
          FROM product_variants pv
          WHERE pv."productId" = p.id AND pv.status = 'ACTIVE'::"VariantStatus"
        ) prices ON true
        WHERE p.id IN (${Prisma.join(memberIds)})
        ORDER BY prices.min_price ${dir} NULLS LAST, p.id ${dir}
      `;
      orderedIds = rows.map((r) => r.id);
    }
    // manual: keep resolveMemberIds order (includes first by position)

    if (opts.cursor) {
      const idx = orderedIds.indexOf(opts.cursor.id);
      orderedIds = idx >= 0 ? orderedIds.slice(idx + 1) : orderedIds;
    }

    const pageIds = orderedIds.slice(0, opts.limit + 1);
    const hasMore = pageIds.length > opts.limit;
    const page = hasMore ? pageIds.slice(0, opts.limit) : pageIds;

    const products = await this.prisma.product.findMany({
      where: { id: { in: page } },
      select: memberProductSelect,
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    const items = await Promise.all(
      page
        .map((id) => byId.get(id))
        .filter((p): p is MemberProduct => Boolean(p))
        .map((p) => this.mapMemberProduct(p, opts.currency)),
    );
    const last = page[page.length - 1];
    const lastProduct = last ? byId.get(last) : undefined;

    return {
      items,
      nextCursor:
        hasMore && lastProduct
          ? encodeCursor(lastProduct.id, lastProduct.createdAt)
          : null,
      hasMore,
      currency: opts.currency,
      baseCurrency: this.currency.getBaseCurrency(),
      exchangeRate: this.currency.getRate(opts.currency).toFixed(6),
    };
  }

  private sortOrderToQuery(sortOrder: CollectionSortOrder): string {
    switch (sortOrder) {
      case CollectionSortOrder.PRICE_ASC:
        return 'price_asc';
      case CollectionSortOrder.PRICE_DESC:
        return 'price_desc';
      case CollectionSortOrder.NAME:
        return 'name';
      case CollectionSortOrder.NEWEST:
        return 'newest';
      default:
        return 'manual';
    }
  }

  private async mapCollection(collection: CollectionRow) {
    let imageUrl = collection.imageUrl;
    if (collection.imageStorageKey && this.storage.usesPrivateReads()) {
      imageUrl = await this.storage.resolveReadUrl(collection.imageStorageKey);
    }
    const { imageStorageKey: _, ...rest } = collection;
    return { ...rest, imageUrl };
  }

  private async mapMemberProduct(product: MemberProduct, displayCurrency?: string) {
    const currency = this.currency.resolveDisplayCurrency(displayCurrency);
    const rate = this.currency.getRate(currency);
    const images = await Promise.all(
      product.images.map(async (img) => {
        const { storageKey, ...rest } = img;
        return {
          ...rest,
          url: this.storage.usesPrivateReads()
            ? await this.storage.resolveReadUrl(storageKey)
            : img.url,
        };
      }),
    );
    const { tags: tagRows, ...rest } = product;
    return {
      ...rest,
      tags: tagRows.map((t) => t.tag),
      images,
      currency,
      baseCurrency: this.currency.getBaseCurrency(),
      exchangeRate: rate.toFixed(6),
      variants: product.variants.map((v) => ({
        ...v,
        priceBase: v.price.toFixed(2),
        compareAtPriceBase: v.compareAtPrice ? v.compareAtPrice.toFixed(2) : null,
        price: this.currency.convertFromBase(v.price, currency).toFixed(2),
        compareAtPrice: v.compareAtPrice
          ? this.currency.convertFromBase(v.compareAtPrice, currency).toFixed(2)
          : null,
        availableQuantity: v.onHandQuantity - v.reservedQuantity,
      })),
    };
  }

  private async assertExists(id: string) {
    const found = await this.prisma.collection.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        slug: true,
        imageStorageKey: true,
        imageMediaId: true,
      },
    });
    if (!found) {
      throw new NotFoundException({
        code: 'COLLECTION_NOT_FOUND',
        message: 'Collection not found',
      });
    }
    return found;
  }

  private async ensureUniqueSlug(base: string, excludeId?: string): Promise<string> {
    const normalized = slugify(base) || `collection-${Date.now()}`;
    let candidate = normalized;
    let i = 2;
    for (;;) {
      const existing = await this.prisma.collection.findFirst({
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

  private async invalidateCaches(slug?: string): Promise<void> {
    await this.cache.delByPrefix(CACHE_KEYS.collectionsPublic);
    if (slug) {
      await this.cache.del(CACHE_KEYS.collectionSlug(slug));
      await this.cache.delByPrefix(`cache:collection:products:${slug}:`);
    }
  }

  private rethrowUnique(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        code: 'COLLECTION_SLUG_TAKEN',
        message: 'Collection slug already exists',
      });
    }
    throw error;
  }
}
