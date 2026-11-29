import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ProductStatus, VariantStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { decodeCursor, encodeCursor } from '../common/dto/pagination.dto';
import { CACHE_KEYS, CacheService } from '../common/services/cache.service';
import { toDecimal } from '../common/utils/money';
import { slugify } from '../common/utils/slugify';
import { CurrencyService } from '../currency/currency.service';
import { PrismaService } from '../database/prisma.service';
import { SearchService } from '../search/search.service';
import { StorageService } from '../storage/storage.service';
import { CreateProductDto } from './dto/create-product.dto';
import { ListProductsQueryDto, ProductSort } from './dto/list-products.dto';
import { UpdateProductDto } from './dto/update-product.dto';

const PRODUCT_SLUG_TTL_SECONDS = 120;

const publicProductSelect = {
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
  category: {
    select: { id: true, name: true, slug: true },
  },
  tags: {
    select: {
      tag: {
        select: { id: true, name: true, slug: true },
      },
    },
  },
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

type PublicProduct = Prisma.ProductGetPayload<{ select: typeof publicProductSelect }>;

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly searchService: SearchService,
    private readonly currency: CurrencyService,
    private readonly cache: CacheService,
    private readonly storage: StorageService,
  ) {}

  async listPublic(query: ListProductsQueryDto, displayCurrency?: string) {
    const currency = this.currency.resolveDisplayCurrency(displayCurrency);
    const limit = query.limit ?? 20;
    const queryInBase = this.priceFiltersToBase(query, currency);
    const sort: ProductSort = query.sort ?? 'newest';
    const where = await this.buildPublicWhere(queryInBase);
    const cursor = decodeCursor(query.cursor);

    if (sort === 'price_asc' || sort === 'price_desc') {
      return this.listByPrice(where, sort, limit, cursor, currency);
    }

    if (sort === 'name') {
      return this.listByName(where, limit, cursor, currency);
    }

    return this.listByNewest(where, limit, cursor, currency);
  }

  async findBySlug(slug: string, displayCurrency?: string) {
    const currency = this.currency.resolveDisplayCurrency(displayCurrency);
    const cacheKey = CACHE_KEYS.productSlug(slug);
    type CachedPayload = Awaited<ReturnType<ProductsService['mapProduct']>>;

    if (currency === this.currency.getBaseCurrency() && !this.storage.usesPrivateReads()) {
      const cached = await this.cache.getJson<CachedPayload>(cacheKey);
      if (cached) return cached;
    }

    const product = await this.prisma.product.findFirst({
      where: {
        slug,
        deletedAt: null,
        status: ProductStatus.ACTIVE,
      },
      select: {
        ...publicProductSelect,
        options: {
          orderBy: { position: 'asc' },
          select: {
            id: true,
            name: true,
            position: true,
            values: {
              orderBy: { position: 'asc' },
              select: { id: true, value: true, position: true },
            },
          },
        },
      },
    });
    if (!product) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }
    const mapped = await this.mapProduct(product, currency);
    if (currency === this.currency.getBaseCurrency() && !this.storage.usesPrivateReads()) {
      await this.cache.setJson(cacheKey, mapped, PRODUCT_SLUG_TTL_SECONDS);
    }
    return mapped;
  }

  /** Admin/create path — always creates at least one default ProductVariant. */
  async create(dto: CreateProductDto) {
    const slug = await this.ensureUniqueSlug(dto.slug?.trim() || slugify(dto.name));
    if (dto.categoryId) {
      await this.assertCategory(dto.categoryId);
    }

    const defaultVariant = dto.defaultVariant;
    const extras = dto.additionalVariants ?? [];

    try {
      const product = await this.prisma.product.create({
        data: {
          name: dto.name.trim(),
          slug,
          description: dto.description,
          status: dto.status ?? ProductStatus.DRAFT,
          categoryId: dto.categoryId,
          seoTitle: dto.seoTitle,
          seoDescription: dto.seoDescription,
          variants: {
            create: [
              {
                sku: defaultVariant.sku.trim(),
                title: defaultVariant.title ?? 'Default',
                price: toDecimal(defaultVariant.price),
                compareAtPrice: defaultVariant.compareAtPrice
                  ? toDecimal(defaultVariant.compareAtPrice)
                  : undefined,
                onHandQuantity: defaultVariant.onHandQuantity ?? 0,
                weightGrams: defaultVariant.weightGrams,
                lowStockThreshold: defaultVariant.lowStockThreshold ?? 5,
                isDefault: true,
                status: VariantStatus.ACTIVE,
              },
              ...extras.map((v) => ({
                sku: v.sku.trim(),
                title: v.title,
                price: toDecimal(v.price),
                compareAtPrice: v.compareAtPrice ? toDecimal(v.compareAtPrice) : undefined,
                onHandQuantity: v.onHandQuantity ?? 0,
                weightGrams: v.weightGrams,
                lowStockThreshold: v.lowStockThreshold ?? 5,
                isDefault: false,
                status: VariantStatus.ACTIVE,
              })),
            ],
          },
        },
        select: { id: true },
      });
      if (dto.tags !== undefined) {
        await this.syncProductTags(product.id, dto.tags);
      }
      const full = await this.prisma.product.findUniqueOrThrow({
        where: { id: product.id },
        select: publicProductSelect,
      });
      return await this.mapProduct(full);
    } catch (error) {
      return this.rethrowUnique(error);
    }
  }

  async update(id: string, dto: UpdateProductDto) {
    const existing = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, slug: true },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }
    if (dto.categoryId) {
      await this.assertCategory(dto.categoryId);
    }

    const data: Prisma.ProductUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.seoTitle !== undefined) data.seoTitle = dto.seoTitle;
    if (dto.seoDescription !== undefined) data.seoDescription = dto.seoDescription;
    if (dto.categoryId !== undefined) {
      data.category = dto.categoryId ? { connect: { id: dto.categoryId } } : { disconnect: true };
    }
    if (dto.slug !== undefined) {
      data.slug = await this.ensureUniqueSlug(dto.slug.trim(), id);
    }

    try {
      const product = await this.prisma.product.update({
        where: { id },
        data,
        select: { id: true, slug: true },
      });
      if (dto.tags !== undefined) {
        await this.syncProductTags(id, dto.tags);
      }
      const full = await this.prisma.product.findUniqueOrThrow({
        where: { id },
        select: publicProductSelect,
      });
      await this.cache.del(
        CACHE_KEYS.productSlug(existing.slug),
        ...(product.slug !== existing.slug ? [CACHE_KEYS.productSlug(product.slug)] : []),
      );
      await this.cache.delByPrefix('cache:collection:');
      return await this.mapProduct(full);
    } catch (error) {
      return this.rethrowUnique(error);
    }
  }

  async softDelete(id: string) {
    const existing = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, slug: true },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }
    const product = await this.prisma.product.update({
      where: { id },
      data: { deletedAt: new Date(), status: ProductStatus.ARCHIVED },
    });
    await this.cache.del(CACHE_KEYS.productSlug(existing.slug));
    return product;
  }

  private async listByNewest(
    where: Prisma.ProductWhereInput,
    limit: number,
    cursor: ReturnType<typeof decodeCursor>,
    currency: string,
  ) {
    const items = await this.prisma.product.findMany({
      where: {
        ...where,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: new Date(cursor.createdAt) } },
                {
                  createdAt: new Date(cursor.createdAt),
                  id: { lt: cursor.id },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: publicProductSelect,
    });
    return await this.paginate(items, limit, currency);
  }

  private async listByName(
    where: Prisma.ProductWhereInput,
    limit: number,
    cursor: ReturnType<typeof decodeCursor>,
    currency: string,
  ) {
    let nameCursor: string | undefined;
    if (cursor) {
      const anchor = await this.prisma.product.findUnique({
        where: { id: cursor.id },
        select: { name: true },
      });
      nameCursor = anchor?.name;
    }

    const items = await this.prisma.product.findMany({
      where: {
        ...where,
        ...(cursor && nameCursor
          ? {
              OR: [{ name: { gt: nameCursor } }, { name: nameCursor, id: { gt: cursor.id } }],
            }
          : {}),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: publicProductSelect,
    });
    return await this.paginate(items, limit, currency);
  }

  private async listByPrice(
    where: Prisma.ProductWhereInput,
    sort: 'price_asc' | 'price_desc',
    limit: number,
    cursor: ReturnType<typeof decodeCursor>,
    currency: string,
  ) {
    const direction = sort === 'price_asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    void direction;

    const filters: Prisma.Sql[] = [
      Prisma.sql`p."deletedAt" IS NULL`,
      Prisma.sql`p.status = 'ACTIVE'::"ProductStatus"`,
    ];

    if (where.categoryId && typeof where.categoryId === 'string') {
      filters.push(Prisma.sql`p."categoryId" = ${where.categoryId}`);
    }

    if (where.id && typeof where.id === 'object' && 'in' in where.id) {
      const ids = where.id.in as string[];
      filters.push(Prisma.sql`p.id = ANY(${ids})`);
    }

    let cursorPrice: Decimal | null = null;
    if (cursor) {
      const anchor = await this.prisma.productVariant.findFirst({
        where: { productId: cursor.id, status: VariantStatus.ACTIVE },
        orderBy: { price: 'asc' },
        select: { price: true },
      });
      cursorPrice = anchor?.price ?? new Decimal(0);
    }

    const orderCmp =
      sort === 'price_asc'
        ? cursor && cursorPrice != null
          ? Prisma.sql`AND (
              prices.min_price > ${cursorPrice}
              OR (prices.min_price = ${cursorPrice} AND p.id > ${cursor.id})
            )`
          : Prisma.empty
        : cursor && cursorPrice != null
          ? Prisma.sql`AND (
              prices.min_price < ${cursorPrice}
              OR (prices.min_price = ${cursorPrice} AND p.id < ${cursor.id})
            )`
          : Prisma.empty;

    const variantPriceFilter =
      where.variants &&
      typeof where.variants === 'object' &&
      'some' in where.variants &&
      where.variants.some &&
      typeof where.variants.some === 'object' &&
      'price' in where.variants.some
        ? (where.variants.some as { price?: { gte?: Decimal; lte?: Decimal } }).price
        : undefined;

    const minPriceFilter =
      variantPriceFilter?.gte != null
        ? Prisma.sql`AND prices.min_price >= ${variantPriceFilter.gte}`
        : Prisma.empty;
    const maxPriceFilter =
      variantPriceFilter?.lte != null
        ? Prisma.sql`AND prices.min_price <= ${variantPriceFilter.lte}`
        : Prisma.empty;

    const rows = await this.prisma.$queryRaw<{ id: string; createdAt: Date }[]>`
      SELECT p.id, p."createdAt"
      FROM products p
      INNER JOIN LATERAL (
        SELECT MIN(pv.price) AS min_price
        FROM product_variants pv
        WHERE pv."productId" = p.id
          AND pv.status = 'ACTIVE'::"VariantStatus"
      ) prices ON prices.min_price IS NOT NULL
      WHERE ${Prisma.join(filters, ' AND ')}
      ${orderCmp}
      ${minPriceFilter}
      ${maxPriceFilter}
      ORDER BY prices.min_price ${sort === 'price_asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`},
               p.id ${sort === 'price_asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`}
      LIMIT ${limit + 1}
    `;

    const pageIds = rows.map((r) => r.id);
    if (!pageIds.length) {
      return await this.paginate([], limit, currency);
    }

    const products = await this.prisma.product.findMany({
      where: { id: { in: pageIds } },
      select: publicProductSelect,
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    const ordered = pageIds.map((id) => byId.get(id)).filter((p): p is PublicProduct => Boolean(p));

    return await this.paginate(ordered, limit, currency);
  }

  private async paginate(items: PublicProduct[], limit: number, currency: string) {
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const last = page[page.length - 1];
    return {
      items: await Promise.all(page.map((p) => this.mapProduct(p, currency))),
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
      hasMore,
      currency,
      baseCurrency: this.currency.getBaseCurrency(),
      exchangeRate: this.currency.getRate(currency).toFixed(6),
    };
  }

  private priceFiltersToBase(
    query: ListProductsQueryDto,
    displayCurrency: string,
  ): ListProductsQueryDto {
    if (displayCurrency === this.currency.getBaseCurrency()) return query;
    return {
      ...query,
      minPrice: query.minPrice
        ? this.currency.convertToBase(query.minPrice, displayCurrency).toNumber()
        : query.minPrice,
      maxPrice: query.maxPrice
        ? this.currency.convertToBase(query.maxPrice, displayCurrency).toNumber()
        : query.maxPrice,
    };
  }

  private async buildPublicWhere(query: ListProductsQueryDto): Promise<Prisma.ProductWhereInput> {
    const where: Prisma.ProductWhereInput = {
      deletedAt: null,
      status: ProductStatus.ACTIVE,
    };

    if (query.q?.trim()) {
      const ids = await this.searchService.searchProductIds(query.q.trim(), 500);
      where.id = { in: ids.length ? ids : ['__none__'] };
    }

    if (query.category?.trim()) {
      const cat = query.category.trim();
      const category = await this.prisma.category.findFirst({
        where: {
          deletedAt: null,
          OR: [{ slug: cat }, { id: cat }],
        },
        select: { id: true },
      });
      where.categoryId = category?.id ?? '__none__';
    }

    const variantSome: Prisma.ProductVariantWhereInput = {
      status: VariantStatus.ACTIVE,
    };

    if (query.minPrice !== undefined || query.maxPrice !== undefined) {
      variantSome.price = {};
      if (query.minPrice !== undefined) {
        variantSome.price.gte = new Decimal(query.minPrice);
      }
      if (query.maxPrice !== undefined) {
        variantSome.price.lte = new Decimal(query.maxPrice);
      }
      where.variants = { some: variantSome };
    }

    if (query.inStock === true) {
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
        {
          variants: {
            some: {
              status: VariantStatus.ACTIVE,
              // available = onHand - reserved > 0 enforced via raw filter below when listing
            },
          },
        },
      ];
      // Prefer EXISTS over giant IN lists for stock filter
      const inStockIds = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT p.id
        FROM products p
        WHERE p."deletedAt" IS NULL
          AND p.status = 'ACTIVE'::"ProductStatus"
          AND EXISTS (
            SELECT 1
            FROM product_variants pv
            WHERE pv."productId" = p.id
              AND pv.status = 'ACTIVE'::"VariantStatus"
              AND (pv."onHandQuantity" - pv."reservedQuantity") > 0
          )
      `;
      const stockIds = inStockIds.map((r) => r.id);
      if (where.id && typeof where.id === 'object' && 'in' in where.id) {
        const existing = new Set(where.id.in as string[]);
        const intersection = stockIds.filter((id) => existing.has(id));
        where.id = { in: intersection.length ? intersection : ['__none__'] };
      } else {
        where.id = { in: stockIds.length ? stockIds : ['__none__'] };
      }
    }

    return where;
  }

  private async mapProduct(product: PublicProduct, displayCurrency?: string) {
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
      tags: tagRows.map((row) => row.tag),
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

  /** Replace product tags by name (case-insensitive upsert). */
  async syncProductTags(productId: string, tagNames: string[]): Promise<void> {
    const normalized = [
      ...new Map(
        tagNames
          .map((name) => name.trim())
          .filter(Boolean)
          .map((name) => [name.toLowerCase(), name] as const),
      ).values(),
    ];

    const tags = await Promise.all(normalized.map((name) => this.findOrCreateTag(name)));

    await this.prisma.$transaction([
      this.prisma.productTag.deleteMany({ where: { productId } }),
      ...(tags.length
        ? [
            this.prisma.productTag.createMany({
              data: tags.map((tag) => ({ productId, tagId: tag.id })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
  }

  async listTags(q?: string, limit = 50) {
    const where: Prisma.TagWhereInput = q?.trim()
      ? {
          OR: [
            { name: { contains: q.trim(), mode: 'insensitive' } },
            { slug: { contains: q.trim(), mode: 'insensitive' } },
          ],
        }
      : {};
    return this.prisma.tag.findMany({
      where,
      orderBy: { name: 'asc' },
      take: Math.min(limit, 100),
      select: { id: true, name: true, slug: true },
    });
  }

  async createTag(name: string) {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new ConflictException({
        code: 'INVALID_TAG_NAME',
        message: 'Tag name is required',
      });
    }
    return this.findOrCreateTag(trimmed);
  }

  private async findOrCreateTag(name: string) {
    const existing = await this.prisma.tag.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
      select: { id: true, name: true, slug: true },
    });
    if (existing) return existing;

    const slug = await this.ensureUniqueTagSlug(slugify(name) || `tag-${Date.now()}`);
    try {
      return await this.prisma.tag.create({
        data: { name, slug },
        select: { id: true, name: true, slug: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const again = await this.prisma.tag.findFirst({
          where: { name: { equals: name, mode: 'insensitive' } },
          select: { id: true, name: true, slug: true },
        });
        if (again) return again;
        throw new ConflictException({
          code: 'TAG_NAME_TAKEN',
          message: 'Tag name already exists',
        });
      }
      throw error;
    }
  }

  private async ensureUniqueTagSlug(base: string): Promise<string> {
    let candidate = base;
    let i = 2;
    for (;;) {
      const existing = await this.prisma.tag.findFirst({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!existing) return candidate;
      candidate = `${base}-${i}`;
      i += 1;
    }
  }

  private async assertProductExists(id: string): Promise<void> {
    const found = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!found) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }
  }

  private async assertCategory(id: string): Promise<void> {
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
    const normalized = slugify(base) || `product-${Date.now()}`;
    let candidate = normalized;
    let i = 2;
    for (;;) {
      const existing = await this.prisma.product.findFirst({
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
        code: 'PRODUCT_CONFLICT',
        message: 'Product slug or variant SKU already exists',
      });
    }
    throw error;
  }
}
