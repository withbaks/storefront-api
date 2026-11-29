import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { CouponType, Prisma, ReviewStatus, Role, VariantStatus } from '@prisma/client';
import { Request, Response } from 'express';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ApiSuccessResponseDto } from '../common/dto/api-response';
import { OffsetPaginationQueryDto } from '../common/dto/pagination.dto';
import { CACHE_KEYS, CacheService } from '../common/services/cache.service';
import { toDecimal } from '../common/utils/money';
import { CategoriesService } from '../categories/categories.service';
import { CreateCategoryDto } from '../categories/dto/create-category.dto';
import { UpdateCategoryDto } from '../categories/dto/update-category.dto';
import { CollectionsService } from '../collections/collections.service';
import {
  AttachCollectionImageDto,
  ReplaceCollectionProductsDto,
  ReplaceCollectionRulesDto,
} from '../collections/dto/collection-rules.dto';
import { CreateCollectionDto } from '../collections/dto/create-collection.dto';
import {
  AdminCollectionListQueryDto,
  AdminCollectionProductsQueryDto,
  AdminTagListQueryDto,
  CreateTagDto,
} from '../collections/dto/list-collections.dto';
import { UpdateCollectionDto } from '../collections/dto/update-collection.dto';
import { CouponsService } from '../coupons/coupons.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import { CreateProductDto } from '../products/dto/create-product.dto';
import { UpdateProductDto } from '../products/dto/update-product.dto';
import { ProductsService } from '../products/products.service';
import { ReviewsService } from '../reviews/reviews.service';
import { ShippingService } from '../shipping/shipping.service';
import { StorageService } from '../storage/storage.service';
import { MediaService } from '../media/media.service';
import { StoreCurrencyService } from '../currency/store-currency.service';
import { AdminService } from './admin.service';
import { AuditService } from './audit.service';
import { CustomRequestsService } from '../custom-requests/custom-requests.service';
import { BlogService } from '../blog/blog.service';
import {
  AdminBlogPostListQueryDto,
  CreateBlogPostDto,
  UpdateBlogPostDto,
} from '../blog/dto/create-blog-post.dto';
import {
  AdminAdjustInventoryDto,
  AdminAuditLogsQueryDto,
  AdminCreateShipmentDto,
  AdminCustomRequestListQueryDto,
  AdminModerateReviewDto,
  AdminOrderListQueryDto,
  AdminProductListQueryDto,
  AdminRefundDto,
  AdminReplyCustomRequestDto,
  AdminUpdateCustomRequestDto,
  AdminUpdateCustomerDto,
  AdminUpdateOrderStatusDto,
  AttachVariantOptionValuesDto,
  CreateCouponDto,
  CreateStoreCurrencyDto,
  CreateProductImageDto,
  CreateProductOptionDto,
  CreateProductOptionValueDto,
  CreateShippingMethodDto,
  CreateVariantDto,
  PresignUploadDto,
  UpdateCouponDto,
  UpdatePaymentInstructionsDto,
  UpdateStoreCurrencyDto,
  UpdateProductOptionDto,
  UpdateProductOptionValueDto,
  UpdateShippingMethodDto,
  UpdateVariantDto,
} from './dto/admin.dto';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly audit: AuditService,
    private readonly productsService: ProductsService,
    private readonly categoriesService: CategoriesService,
    private readonly collectionsService: CollectionsService,
    private readonly inventoryService: InventoryService,
    private readonly ordersService: OrdersService,
    private readonly paymentsService: PaymentsService,
    private readonly couponsService: CouponsService,
    private readonly shippingService: ShippingService,
    private readonly reviewsService: ReviewsService,
    private readonly storageService: StorageService,
    private readonly mediaService: MediaService,
    private readonly cache: CacheService,
    private readonly prisma: PrismaService,
    private readonly storeCurrencyService: StoreCurrencyService,
    private readonly customRequestsService: CustomRequestsService,
    private readonly blogService: BlogService,
  ) {}

  // ── Stats / audit / customers ────────────────────────────────────────────

  @RequirePermissions('dashboard.read')
  @Get('stats')
  stats() {
    return this.adminService.stats();
  }

  @RequirePermissions('audit.read')
  @Get('audit-logs')
  auditLogs(@Query() query: AdminAuditLogsQueryDto) {
    return this.audit.list(query);
  }

  @RequirePermissions('customers.read')
  @Get('customers')
  customers(@Query() query: OffsetPaginationQueryDto) {
    return this.adminService.listCustomers(query);
  }

  @RequirePermissions('customers.read')
  @Get('customers/:id')
  customer(@Param('id') id: string) {
    return this.adminService.getCustomer(id);
  }

  @RequirePermissions('customers.write')
  @Patch('customers/:id')
  async updateCustomer(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminUpdateCustomerDto,
    @Req() req: Request,
  ) {
    const result = await this.adminService.setCustomerStatus(id, dto.status);
    await this.audit.log({
      actorUserId: user.id,
      action: 'customer.update_status',
      entityType: 'User',
      entityId: id,
      metadata: { status: dto.status },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return result;
  }

  // ── Products ─────────────────────────────────────────────────────────────

  @RequirePermissions('products.read')
  @Get('products')
  listProducts(@Query() query: AdminProductListQueryDto) {
    return this.adminService.listProducts(query);
  }

  @RequirePermissions('products.write')
  @Post('products')
  async createProduct(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateProductDto,
    @Req() req: Request,
  ) {
    const product = await this.productsService.create(dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'product.create',
      entityType: 'Product',
      entityId: product.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return product;
  }

  @RequirePermissions('products.read')
  @Get('products/:id')
  getProduct(@Param('id') id: string) {
    return this.adminService.getProduct(id);
  }

  @RequirePermissions('products.write')
  @Patch('products/:id')
  async updateProduct(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateProductDto,
    @Req() req: Request,
  ) {
    const product = await this.productsService.update(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'product.update',
      entityType: 'Product',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return product;
  }

  @RequirePermissions('products.write')
  @Delete('products/:id')
  @HttpCode(204)
  async deleteProduct(@CurrentUser() user: AuthUser, @Param('id') id: string, @Req() req: Request) {
    await this.productsService.softDelete(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'product.delete',
      entityType: 'Product',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @RequirePermissions('products.read')
  @Get('products/:id/variants')
  listVariants(@Param('id') productId: string) {
    return this.adminService.listVariants(productId);
  }

  @RequirePermissions('products.write')
  @Post('products/:id/variants')
  async createVariant(
    @CurrentUser() user: AuthUser,
    @Param('id') productId: string,
    @Body() dto: CreateVariantDto,
    @Req() req: Request,
  ) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, deletedAt: null },
    });
    if (!product) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }
    if (dto.isDefault) {
      await this.prisma.productVariant.updateMany({
        where: { productId },
        data: { isDefault: false },
      });
    }
    const variant = await this.prisma.productVariant.create({
      data: {
        productId,
        sku: dto.sku.trim(),
        title: dto.title ?? null,
        price: toDecimal(dto.price),
        compareAtPrice: dto.compareAtPrice ? toDecimal(dto.compareAtPrice) : null,
        onHandQuantity: dto.onHandQuantity ?? 0,
        weightGrams: dto.weightGrams,
        status: dto.status ?? VariantStatus.ACTIVE,
        isDefault: dto.isDefault ?? false,
      },
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'variant.create',
      entityType: 'ProductVariant',
      entityId: variant.id,
      metadata: { productId },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return variant;
  }

  @RequirePermissions('products.write')
  @Patch('products/:id/variants/:variantId')
  async updateVariant(
    @CurrentUser() user: AuthUser,
    @Param('id') productId: string,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateVariantDto,
    @Req() req: Request,
  ) {
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, productId },
    });
    if (!variant) {
      throw new NotFoundException({
        code: 'VARIANT_NOT_FOUND',
        message: 'Variant not found',
      });
    }
    if (dto.isDefault) {
      await this.prisma.productVariant.updateMany({
        where: { productId },
        data: { isDefault: false },
      });
    }
    const updated = await this.prisma.productVariant.update({
      where: { id: variantId },
      data: {
        ...(dto.sku !== undefined ? { sku: dto.sku.trim() } : {}),
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.price !== undefined ? { price: toDecimal(dto.price) } : {}),
        ...(dto.compareAtPrice !== undefined
          ? {
              compareAtPrice: dto.compareAtPrice == null ? null : toDecimal(dto.compareAtPrice),
            }
          : {}),
        ...(dto.weightGrams !== undefined ? { weightGrams: dto.weightGrams } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
      },
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'variant.update',
      entityType: 'ProductVariant',
      entityId: variantId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return updated;
  }

  @RequirePermissions('products.write')
  @Delete('products/:id/variants/:variantId')
  @HttpCode(204)
  async deleteVariant(
    @CurrentUser() user: AuthUser,
    @Param('id') productId: string,
    @Param('variantId') variantId: string,
    @Req() req: Request,
  ) {
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, productId },
    });
    if (!variant) {
      throw new NotFoundException({
        code: 'VARIANT_NOT_FOUND',
        message: 'Variant not found',
      });
    }
    await this.prisma.productVariant.update({
      where: { id: variantId },
      data: { status: VariantStatus.DISABLED },
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'variant.disable',
      entityType: 'ProductVariant',
      entityId: variantId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @RequirePermissions('products.write')
  @Post('products/:id/options')
  async createOption(
    @CurrentUser() user: AuthUser,
    @Param('id') productId: string,
    @Body() dto: CreateProductOptionDto,
    @Req() req: Request,
  ) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, deletedAt: null },
      select: { id: true, slug: true },
    });
    if (!product) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }
    try {
      const option = await this.prisma.productOption.create({
        data: {
          productId,
          name: dto.name.trim(),
          position: dto.position ?? 0,
        },
        include: { values: true },
      });
      await this.cache.del(CACHE_KEYS.productSlug(product.slug));
      await this.audit.log({
        actorUserId: user.id,
        action: 'product_option.create',
        entityType: 'ProductOption',
        entityId: option.id,
        metadata: { productId },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return option;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BadRequestException({
          code: 'OPTION_NAME_TAKEN',
          message: 'Option name already exists on this product',
        });
      }
      throw error;
    }
  }

  @RequirePermissions('products.write')
  @Post('products/:id/options/:optionId/values')
  async createOptionValue(
    @CurrentUser() user: AuthUser,
    @Param('id') productId: string,
    @Param('optionId') optionId: string,
    @Body() dto: CreateProductOptionValueDto,
    @Req() req: Request,
  ) {
    const option = await this.prisma.productOption.findFirst({
      where: { id: optionId, productId },
      include: { product: { select: { slug: true } } },
    });
    if (!option) {
      throw new NotFoundException({
        code: 'OPTION_NOT_FOUND',
        message: 'Product option not found',
      });
    }
    try {
      const value = await this.prisma.productOptionValue.create({
        data: {
          optionId,
          value: dto.value.trim(),
          position: dto.position ?? 0,
        },
      });
      await this.cache.del(CACHE_KEYS.productSlug(option.product.slug));
      await this.audit.log({
        actorUserId: user.id,
        action: 'product_option_value.create',
        entityType: 'ProductOptionValue',
        entityId: value.id,
        metadata: { productId, optionId },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return value;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BadRequestException({
          code: 'OPTION_VALUE_TAKEN',
          message: 'Option value already exists on this option',
        });
      }
      throw error;
    }
  }

  @RequirePermissions('products.write')
  @Patch('options/:optionId')
  async updateOption(
    @CurrentUser() user: AuthUser,
    @Param('optionId') optionId: string,
    @Body() dto: UpdateProductOptionDto,
    @Req() req: Request,
  ) {
    const option = await this.prisma.productOption.findUnique({
      where: { id: optionId },
      include: { product: { select: { slug: true } } },
    });
    if (!option) {
      throw new NotFoundException({
        code: 'OPTION_NOT_FOUND',
        message: 'Product option not found',
      });
    }
    try {
      const updated = await this.prisma.productOption.update({
        where: { id: optionId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.position !== undefined ? { position: dto.position } : {}),
        },
        include: { values: { orderBy: { position: 'asc' } } },
      });
      await this.cache.del(CACHE_KEYS.productSlug(option.product.slug));
      await this.audit.log({
        actorUserId: user.id,
        action: 'product_option.update',
        entityType: 'ProductOption',
        entityId: optionId,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return updated;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BadRequestException({
          code: 'OPTION_NAME_TAKEN',
          message: 'Option name already exists on this product',
        });
      }
      throw error;
    }
  }

  @RequirePermissions('products.write')
  @Delete('options/:optionId')
  @HttpCode(204)
  async deleteOption(
    @CurrentUser() user: AuthUser,
    @Param('optionId') optionId: string,
    @Req() req: Request,
  ) {
    const option = await this.prisma.productOption.findUnique({
      where: { id: optionId },
      include: { product: { select: { slug: true } } },
    });
    if (!option) {
      throw new NotFoundException({
        code: 'OPTION_NOT_FOUND',
        message: 'Product option not found',
      });
    }
    await this.prisma.productOption.delete({ where: { id: optionId } });
    await this.cache.del(CACHE_KEYS.productSlug(option.product.slug));
    await this.audit.log({
      actorUserId: user.id,
      action: 'product_option.delete',
      entityType: 'ProductOption',
      entityId: optionId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @RequirePermissions('products.write')
  @Patch('option-values/:valueId')
  async updateOptionValue(
    @CurrentUser() user: AuthUser,
    @Param('valueId') valueId: string,
    @Body() dto: UpdateProductOptionValueDto,
    @Req() req: Request,
  ) {
    const value = await this.prisma.productOptionValue.findUnique({
      where: { id: valueId },
      include: {
        option: { include: { product: { select: { slug: true } } } },
      },
    });
    if (!value) {
      throw new NotFoundException({
        code: 'OPTION_VALUE_NOT_FOUND',
        message: 'Option value not found',
      });
    }
    try {
      const updated = await this.prisma.productOptionValue.update({
        where: { id: valueId },
        data: {
          ...(dto.value !== undefined ? { value: dto.value.trim() } : {}),
          ...(dto.position !== undefined ? { position: dto.position } : {}),
        },
      });
      await this.cache.del(CACHE_KEYS.productSlug(value.option.product.slug));
      await this.audit.log({
        actorUserId: user.id,
        action: 'product_option_value.update',
        entityType: 'ProductOptionValue',
        entityId: valueId,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return updated;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BadRequestException({
          code: 'OPTION_VALUE_TAKEN',
          message: 'Option value already exists on this option',
        });
      }
      throw error;
    }
  }

  @RequirePermissions('products.write')
  @Delete('option-values/:valueId')
  @HttpCode(204)
  async deleteOptionValue(
    @CurrentUser() user: AuthUser,
    @Param('valueId') valueId: string,
    @Req() req: Request,
  ) {
    const value = await this.prisma.productOptionValue.findUnique({
      where: { id: valueId },
      include: {
        option: { include: { product: { select: { slug: true } } } },
      },
    });
    if (!value) {
      throw new NotFoundException({
        code: 'OPTION_VALUE_NOT_FOUND',
        message: 'Option value not found',
      });
    }
    await this.prisma.productOptionValue.delete({ where: { id: valueId } });
    await this.cache.del(CACHE_KEYS.productSlug(value.option.product.slug));
    await this.audit.log({
      actorUserId: user.id,
      action: 'product_option_value.delete',
      entityType: 'ProductOptionValue',
      entityId: valueId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @RequirePermissions('products.write')
  @Patch('variants/:id')
  async attachVariantOptionValues(
    @CurrentUser() user: AuthUser,
    @Param('id') variantId: string,
    @Body() dto: AttachVariantOptionValuesDto,
    @Req() req: Request,
  ) {
    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      include: { product: { select: { id: true, slug: true } } },
    });
    if (!variant) {
      throw new NotFoundException({
        code: 'VARIANT_NOT_FOUND',
        message: 'Variant not found',
      });
    }

    const uniqueIds = [...new Set(dto.optionValueIds)];
    if (uniqueIds.length) {
      const values = await this.prisma.productOptionValue.findMany({
        where: { id: { in: uniqueIds } },
        include: { option: { select: { productId: true, id: true } } },
      });
      if (values.length !== uniqueIds.length) {
        throw new BadRequestException({
          code: 'OPTION_VALUE_NOT_FOUND',
          message: 'One or more option values were not found',
        });
      }
      for (const v of values) {
        if (v.option.productId !== variant.productId) {
          throw new BadRequestException({
            code: 'OPTION_VALUE_PRODUCT_MISMATCH',
            message: 'Option values must belong to the same product as the variant',
          });
        }
      }
      const optionIds = values.map((v) => v.option.id);
      if (new Set(optionIds).size !== optionIds.length) {
        throw new BadRequestException({
          code: 'DUPLICATE_OPTION',
          message: 'At most one value per option may be attached to a variant',
        });
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.variantOptionValue.deleteMany({ where: { variantId } });
      if (uniqueIds.length) {
        await tx.variantOptionValue.createMany({
          data: uniqueIds.map((optionValueId) => ({ variantId, optionValueId })),
        });
      }
      return tx.productVariant.findUnique({
        where: { id: variantId },
        include: {
          optionValues: {
            include: {
              optionValue: {
                include: { option: { select: { id: true, name: true } } },
              },
            },
          },
        },
      });
    });

    await this.cache.del(CACHE_KEYS.productSlug(variant.product.slug));
    await this.audit.log({
      actorUserId: user.id,
      action: 'variant.option_values',
      entityType: 'ProductVariant',
      entityId: variantId,
      metadata: { optionValueIds: uniqueIds },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return updated;
  }

  @RequirePermissions('products.write')
  @Post('products/:id/images')
  async addImage(
    @CurrentUser() user: AuthUser,
    @Param('id') productId: string,
    @Body() dto: CreateProductImageDto,
    @Req() req: Request,
  ) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, deletedAt: null },
      select: { id: true, slug: true },
    });
    if (!product) {
      throw new NotFoundException({
        code: 'PRODUCT_NOT_FOUND',
        message: 'Product not found',
      });
    }
    const resolved = await this.mediaService.resolveForAttach({
      mediaId: dto.mediaId,
      storageKey: dto.storageKey,
      url: dto.url,
      alt: dto.alt,
      assertLegacyPrefix: 'products',
    });
    const image = await this.prisma.productImage.create({
      data: {
        productId,
        mediaId: resolved.mediaId,
        storageKey: resolved.storageKey,
        url: resolved.url,
        alt: resolved.alt,
        variantId: dto.variantId,
        position: dto.position ?? 0,
        width: resolved.width,
        height: resolved.height,
      },
    });
    await this.cache.del(CACHE_KEYS.productSlug(product.slug));
    await this.audit.log({
      actorUserId: user.id,
      action: 'product_image.create',
      entityType: 'ProductImage',
      entityId: image.id,
      metadata: { productId, mediaId: resolved.mediaId },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return image;
  }

  @RequirePermissions('products.write')
  @Delete('products/:id/images/:imageId')
  @HttpCode(204)
  async deleteImage(
    @CurrentUser() user: AuthUser,
    @Param('id') productId: string,
    @Param('imageId') imageId: string,
    @Req() req: Request,
  ) {
    const image = await this.prisma.productImage.findFirst({
      where: { id: imageId, productId },
      include: { product: { select: { slug: true } } },
    });
    if (!image) {
      throw new NotFoundException({
        code: 'IMAGE_NOT_FOUND',
        message: 'Image not found',
      });
    }
    await this.prisma.productImage.delete({ where: { id: imageId } });
    // Detach only when linked to the media library; delete orphaned legacy storage.
    if (!image.mediaId) {
      await this.storageService.deleteObject(image.storageKey).catch(() => undefined);
    }
    await this.cache.del(CACHE_KEYS.productSlug(image.product.slug));
    await this.audit.log({
      actorUserId: user.id,
      action: 'product_image.delete',
      entityType: 'ProductImage',
      entityId: imageId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @RequirePermissions('products.write')
  @Post('uploads/product-images')
  async presignUpload(
    @CurrentUser() user: AuthUser,
    @Body() dto: PresignUploadDto,
    @Req() req: Request,
  ) {
    const result = await this.storageService.createProductImageUpload({
      contentType: dto.contentType,
      extension: dto.extension,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'upload.presign',
      entityType: 'StorageObject',
      entityId: result.storageKey,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return result;
  }

  // ── Categories ───────────────────────────────────────────────────────────

  @RequirePermissions('categories.read')
  @Get('categories')
  listCategories() {
    return this.categoriesService.listPublic();
  }

  @RequirePermissions('categories.write')
  @Post('categories')
  async createCategory(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCategoryDto,
    @Req() req: Request,
  ) {
    const category = await this.categoriesService.create(dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'category.create',
      entityType: 'Category',
      entityId: category!.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return category;
  }

  @RequirePermissions('categories.write')
  @Patch('categories/:id')
  async updateCategory(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateCategoryDto,
    @Req() req: Request,
  ) {
    const category = await this.categoriesService.update(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'category.update',
      entityType: 'Category',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return category;
  }

  @RequirePermissions('categories.write')
  @Delete('categories/:id')
  @HttpCode(204)
  async deleteCategory(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    await this.categoriesService.softDelete(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'category.delete',
      entityType: 'Category',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  // ── Tags ─────────────────────────────────────────────────────────────────

  @RequirePermissions('categories.read')
  @Get('tags')
  listTags(@Query() query: AdminTagListQueryDto) {
    return this.productsService.listTags(query.q, query.limit ?? 50);
  }

  @RequirePermissions('categories.write')
  @Post('tags')
  async createTag(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateTagDto,
    @Req() req: Request,
  ) {
    const tag = await this.productsService.createTag(dto.name);
    await this.audit.log({
      actorUserId: user.id,
      action: 'tag.create',
      entityType: 'Tag',
      entityId: tag.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return tag;
  }

  // ── Collections ──────────────────────────────────────────────────────────

  @RequirePermissions('collections.read')
  @Get('collections')
  listCollections(@Query() query: AdminCollectionListQueryDto) {
    return this.collectionsService.listAdmin(query);
  }

  @RequirePermissions('collections.write')
  @Post('collections')
  async createCollection(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCollectionDto,
    @Req() req: Request,
  ) {
    const collection = await this.collectionsService.create(dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'collection.create',
      entityType: 'Collection',
      entityId: collection.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return collection;
  }

  @RequirePermissions('collections.read')
  @Get('collections/:id')
  getCollection(@Param('id') id: string) {
    return this.collectionsService.getAdmin(id);
  }

  @RequirePermissions('collections.write')
  @Patch('collections/:id')
  async updateCollection(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateCollectionDto,
    @Req() req: Request,
  ) {
    const collection = await this.collectionsService.update(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'collection.update',
      entityType: 'Collection',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return collection;
  }

  @RequirePermissions('collections.write')
  @Delete('collections/:id')
  @HttpCode(204)
  async deleteCollection(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    await this.collectionsService.softDelete(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'collection.delete',
      entityType: 'Collection',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @RequirePermissions('collections.write')
  @Put('collections/:id/rules')
  async replaceCollectionRules(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReplaceCollectionRulesDto,
    @Req() req: Request,
  ) {
    const collection = await this.collectionsService.replaceRules(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'collection.replace_rules',
      entityType: 'Collection',
      entityId: id,
      metadata: { ruleCount: dto.rules.length, disjunctive: dto.disjunctive },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return collection;
  }

  @RequirePermissions('collections.write')
  @Put('collections/:id/products')
  async replaceCollectionProducts(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReplaceCollectionProductsDto,
    @Req() req: Request,
  ) {
    const collection = await this.collectionsService.replaceProducts(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'collection.replace_products',
      entityType: 'Collection',
      entityId: id,
      metadata: { productCount: dto.products.length },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return collection;
  }

  @RequirePermissions('collections.read')
  @Get('collections/:id/products')
  listCollectionProducts(
    @Param('id') id: string,
    @Query() query: AdminCollectionProductsQueryDto,
  ) {
    return this.collectionsService.listAdminProducts(id, query);
  }

  @RequirePermissions('collections.write')
  @Post('uploads/collection-images')
  async presignCollectionImage(
    @CurrentUser() user: AuthUser,
    @Body() dto: PresignUploadDto,
    @Req() req: Request,
  ) {
    const result = await this.storageService.createCollectionImageUpload({
      contentType: dto.contentType,
      extension: dto.extension,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'upload.presign',
      entityType: 'StorageObject',
      entityId: result.storageKey,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return result;
  }

  @RequirePermissions('collections.write')
  @Post('collections/:id/image')
  async attachCollectionImage(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AttachCollectionImageDto,
    @Req() req: Request,
  ) {
    const collection = await this.collectionsService.attachImage(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'collection.attach_image',
      entityType: 'Collection',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return collection;
  }

  @RequirePermissions('collections.write')
  @Delete('collections/:id/image')
  async clearCollectionImage(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    const collection = await this.collectionsService.clearImage(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'collection.clear_image',
      entityType: 'Collection',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return collection;
  }

  // ── Inventory ────────────────────────────────────────────────────────────

  @RequirePermissions('inventory.write')
  @Post('inventory/:variantId/adjust')
  async adjustInventory(
    @CurrentUser() user: AuthUser,
    @Param('variantId') variantId: string,
    @Body() dto: AdminAdjustInventoryDto,
    @Req() req: Request,
  ) {
    const result = await this.inventoryService.adjust(variantId, dto.delta, {
      actorUserId: user.id,
      reason: dto.reason,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'inventory.adjust',
      entityType: 'ProductVariant',
      entityId: variantId,
      metadata: { delta: dto.delta, reason: dto.reason },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return result;
  }

  @RequirePermissions('inventory.read')
  @Get('inventory/low-stock')
  lowStock() {
    return this.inventoryService.listLowStock();
  }

  // ── Orders ───────────────────────────────────────────────────────────────

  @RequirePermissions('orders.read')
  @Get('orders')
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  listOrders(@Query() query: AdminOrderListQueryDto) {
    return this.ordersService.adminList(query);
  }

  @RequirePermissions('orders.read')
  @Get('orders/export.csv')
  async exportOrders(@Query() query: AdminOrderListQueryDto, @Res() res: Response) {
    const csv = await this.ordersService.adminExportCsv({
      status: query.status,
      q: query.q,
      from: query.from,
      to: query.to,
    });
    res
      .type('text/csv')
      .setHeader('Content-Disposition', 'attachment; filename="orders.csv"')
      .send(csv);
  }

  @RequirePermissions('orders.read')
  @Get('orders/:id')
  getOrder(@Param('id') id: string) {
    return this.ordersService.getById(id);
  }

  @RequirePermissions('orders.write')
  @Post('orders/:id/shipments')
  async createShipment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminCreateShipmentDto,
    @Req() req: Request,
  ) {
    const shipment = await this.ordersService.createShipment(
      id,
      {
        carrier: dto.carrier,
        trackingNumber: dto.trackingNumber,
        trackingUrl: dto.trackingUrl,
      },
      user.id,
    );
    await this.audit.log({
      actorUserId: user.id,
      action: 'order.shipment_create',
      entityType: 'Shipment',
      entityId: shipment.id,
      metadata: { orderId: id, carrier: dto.carrier },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return shipment;
  }

  @RequirePermissions('orders.write')
  @Patch('orders/:id')
  async updateOrderStatus(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminUpdateOrderStatusDto,
    @Req() req: Request,
  ) {
    const order = await this.ordersService.adminUpdateStatus(id, dto.status, user.id, dto.note, {
      restock: dto.restock,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'order.status_update',
      entityType: 'Order',
      entityId: id,
      metadata: { status: dto.status, note: dto.note },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return order;
  }

  @RequirePermissions('orders.write')
  @Post('orders/:id/refunds')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async refundOrder(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminRefundDto,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() req: Request,
  ) {
    const refund = await this.paymentsService.adminRefund(id, dto.amount, dto.reason, {
      restock: dto.restock,
      actorUserId: user.id,
      idempotencyKey,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'order.refund',
      entityType: 'Order',
      entityId: id,
      metadata: { amount: dto.amount, reason: dto.reason },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return refund;
  }

  @RequirePermissions('orders.write')
  @Post('orders/:id/confirm-payment')
  async confirmPayment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    const order = await this.paymentsService.confirmOfflinePayment(id, user.id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'order.confirm_payment',
      entityType: 'Order',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return order;
  }

  @RequirePermissions('payments.read')
  @Get('payment-instructions')
  getPaymentInstructions() {
    return this.paymentsService.getPaymentInstructions();
  }

  @RequirePermissions('payments.write')
  @Put('payment-instructions')
  async updatePaymentInstructions(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdatePaymentInstructionsDto,
    @Req() req: Request,
  ) {
    const instructions = await this.paymentsService.updatePaymentInstructions(dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'payment_instructions.update',
      entityType: 'PaymentInstructions',
      entityId: 'default',
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return instructions;
  }

  // ── Coupons ──────────────────────────────────────────────────────────────

  @RequirePermissions('coupons.read')
  @Get('coupons')
  listCoupons() {
    return this.couponsService.listAdmin();
  }

  @RequirePermissions('coupons.write')
  @Post('coupons')
  async createCoupon(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCouponDto,
    @Req() req: Request,
  ) {
    const coupon = await this.couponsService.create({
      code: dto.code,
      type: dto.type,
      value: toDecimal(dto.value),
      minSubtotal: dto.minSubtotal ? toDecimal(dto.minSubtotal) : undefined,
      maxRedemptions: dto.maxRedemptions,
      perUserLimit: dto.perUserLimit,
      startsAt: dto.startsAt,
      endsAt: dto.endsAt,
      isActive: dto.isActive ?? true,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'coupon.create',
      entityType: 'Coupon',
      entityId: coupon.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return coupon;
  }

  @RequirePermissions('coupons.write')
  @Patch('coupons/:id')
  async updateCoupon(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateCouponDto,
    @Req() req: Request,
  ) {
    const data: Prisma.CouponUpdateInput = {};
    if (dto.type !== undefined) data.type = dto.type as CouponType;
    if (dto.value !== undefined) data.value = toDecimal(dto.value);
    if (dto.minSubtotal !== undefined) {
      data.minSubtotal = dto.minSubtotal == null ? null : toDecimal(dto.minSubtotal);
    }
    if (dto.maxRedemptions !== undefined) data.maxRedemptions = dto.maxRedemptions;
    if (dto.perUserLimit !== undefined) data.perUserLimit = dto.perUserLimit;
    if (dto.startsAt !== undefined) data.startsAt = dto.startsAt;
    if (dto.endsAt !== undefined) data.endsAt = dto.endsAt;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;

    const coupon = await this.couponsService.update(id, data);
    await this.audit.log({
      actorUserId: user.id,
      action: 'coupon.update',
      entityType: 'Coupon',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return coupon;
  }

  @RequirePermissions('coupons.write')
  @Delete('coupons/:id')
  @HttpCode(204)
  async deleteCoupon(@CurrentUser() user: AuthUser, @Param('id') id: string, @Req() req: Request) {
    await this.couponsService.softDelete(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'coupon.delete',
      entityType: 'Coupon',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  // ── Currencies ───────────────────────────────────────────────────────────

  @RequirePermissions('currencies.read')
  @Get('currencies')
  listCurrencies() {
    return this.storeCurrencyService.listAdmin();
  }

  @RequirePermissions('currencies.write')
  @Post('currencies')
  async createCurrency(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateStoreCurrencyDto,
    @Req() req: Request,
  ) {
    const currency = await this.storeCurrencyService.create({
      code: dto.code,
      name: dto.name,
      rateFromBase: toDecimal(dto.rateFromBase),
      isEnabled: dto.isEnabled,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'currency.create',
      entityType: 'StoreCurrency',
      entityId: currency.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return currency;
  }

  @RequirePermissions('currencies.write')
  @Patch('currencies/:id')
  async updateCurrency(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateStoreCurrencyDto,
    @Req() req: Request,
  ) {
    const currency = await this.storeCurrencyService.update(id, {
      name: dto.name,
      rateFromBase: dto.rateFromBase !== undefined ? toDecimal(dto.rateFromBase) : undefined,
      isEnabled: dto.isEnabled,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'currency.update',
      entityType: 'StoreCurrency',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return currency;
  }

  @RequirePermissions('currencies.write')
  @Post('currencies/:id/set-default')
  async setDefaultCurrency(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    const currencies = await this.storeCurrencyService.setDefault(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'currency.set_default',
      entityType: 'StoreCurrency',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return { currencies };
  }

  @RequirePermissions('currencies.write')
  @Delete('currencies/:id')
  @HttpCode(204)
  async deleteCurrency(@CurrentUser() user: AuthUser, @Param('id') id: string, @Req() req: Request) {
    await this.storeCurrencyService.delete(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'currency.delete',
      entityType: 'StoreCurrency',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  // ── Shipping ─────────────────────────────────────────────────────────────

  @RequirePermissions('shipping.read')
  @Get('shipping-methods')
  listShipping() {
    return this.shippingService.listAdmin();
  }

  @RequirePermissions('shipping.write')
  @Post('shipping-methods')
  async createShipping(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateShippingMethodDto,
    @Req() req: Request,
  ) {
    const method = await this.shippingService.create({
      name: dto.name,
      description: dto.description,
      price: toDecimal(dto.price),
      estimatedDaysMin: dto.estimatedDaysMin,
      estimatedDaysMax: dto.estimatedDaysMax,
      isActive: dto.isActive ?? true,
      position: dto.position ?? 0,
    });
    await this.audit.log({
      actorUserId: user.id,
      action: 'shipping_method.create',
      entityType: 'ShippingMethod',
      entityId: method.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return method;
  }

  @RequirePermissions('shipping.write')
  @Patch('shipping-methods/:id')
  async updateShipping(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateShippingMethodDto,
    @Req() req: Request,
  ) {
    const data: Prisma.ShippingMethodUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.price !== undefined) data.price = toDecimal(dto.price);
    if (dto.estimatedDaysMin !== undefined) data.estimatedDaysMin = dto.estimatedDaysMin;
    if (dto.estimatedDaysMax !== undefined) data.estimatedDaysMax = dto.estimatedDaysMax;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.position !== undefined) data.position = dto.position;

    const method = await this.shippingService.update(id, data);
    await this.audit.log({
      actorUserId: user.id,
      action: 'shipping_method.update',
      entityType: 'ShippingMethod',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return method;
  }

  @RequirePermissions('shipping.write')
  @Delete('shipping-methods/:id')
  @HttpCode(204)
  async deleteShipping(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    await this.shippingService.softDelete(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'shipping_method.delete',
      entityType: 'ShippingMethod',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  // ── Reviews ──────────────────────────────────────────────────────────────

  @RequirePermissions('reviews.write')
  @Patch('reviews/:id')
  async moderateReview(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminModerateReviewDto,
    @Req() req: Request,
  ) {
    const review = await this.reviewsService.moderate(id, dto.status as ReviewStatus);
    await this.audit.log({
      actorUserId: user.id,
      action: 'review.moderate',
      entityType: 'Review',
      entityId: id,
      metadata: { status: dto.status },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return review;
  }

  // ── Custom requests ──────────────────────────────────────────────────────

  @RequirePermissions('custom_requests.read')
  @Get('custom-requests')
  listCustomRequests(@Query() query: AdminCustomRequestListQueryDto) {
    return this.customRequestsService.listAdmin(query);
  }

  @RequirePermissions('custom_requests.read')
  @Get('custom-requests/:id')
  getCustomRequest(@Param('id') id: string) {
    return this.customRequestsService.getAdminById(id);
  }

  @RequirePermissions('custom_requests.write')
  @Patch('custom-requests/:id')
  async updateCustomRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminUpdateCustomRequestDto,
    @Req() req: Request,
  ) {
    const before = await this.customRequestsService.getAdminById(id);
    const result = await this.customRequestsService.updateAdmin(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'custom_request.update',
      entityType: 'CustomRequest',
      entityId: id,
      metadata: {
        fromStatus: before.status,
        toStatus: result.status,
        adminNoteUpdated: dto.adminNote !== undefined,
      },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return result;
  }

  @RequirePermissions('custom_requests.write')
  @Post('custom-requests/:id/reply')
  async replyCustomRequest(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminReplyCustomRequestDto,
    @Req() req: Request,
  ) {
    const result = await this.customRequestsService.replyAdmin(
      id,
      dto.body,
      user.id,
    );
    await this.audit.log({
      actorUserId: user.id,
      action: 'custom_request.reply',
      entityType: 'CustomRequest',
      entityId: id,
      metadata: {
        status: result.status,
        replyLength: dto.body.trim().length,
      },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return result;
  }

  // ── Blog ─────────────────────────────────────────────────────────────────

  @RequirePermissions('blog.read')
  @Get('blog-posts')
  listBlogPosts(@Query() query: AdminBlogPostListQueryDto) {
    return this.blogService.listAdmin(query);
  }

  @RequirePermissions('blog.read')
  @Get('blog-posts/:id')
  getBlogPost(@Param('id') id: string) {
    return this.blogService.getAdmin(id);
  }

  @RequirePermissions('blog.write')
  @Post('blog-posts')
  async createBlogPost(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateBlogPostDto,
    @Req() req: Request,
  ) {
    const post = await this.blogService.create(dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'blog_post.create',
      entityType: 'BlogPost',
      entityId: post.id,
      metadata: { slug: post.slug, status: post.status },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return post;
  }

  @RequirePermissions('blog.write')
  @Patch('blog-posts/:id')
  async updateBlogPost(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateBlogPostDto,
    @Req() req: Request,
  ) {
    const post = await this.blogService.update(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'blog_post.update',
      entityType: 'BlogPost',
      entityId: id,
      metadata: { slug: post.slug, status: post.status },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return post;
  }

  @RequirePermissions('blog.write')
  @Delete('blog-posts/:id')
  @HttpCode(204)
  async deleteBlogPost(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    await this.blogService.softDelete(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'blog_post.delete',
      entityType: 'BlogPost',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
}
