import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CouponType,
  CustomRequestStatus,
  OrderStatus,
  ReviewStatus,
  UserStatus,
  VariantStatus,
} from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  CursorPaginationQueryDto,
  OffsetPaginationQueryDto,
} from '../../common/dto/pagination.dto';

export class AdminAdjustInventoryDto {
  @ApiProperty({ description: 'Positive restocks; negative adjusts down' })
  @Type(() => Number)
  @IsInt()
  delta!: number;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

export class AdminUpdateOrderStatusDto {
  @ApiProperty({ enum: OrderStatus })
  @IsEnum(OrderStatus)
  status!: OrderStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description: 'When cancelling a paid order, restock inventory (default true)',
  })
  @IsOptional()
  @IsBoolean()
  restock?: boolean;
}

export class AdminRefundDto {
  @ApiProperty({ description: 'Decimal string amount' })
  @IsString()
  @MinLength(1)
  amount!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({
    description: 'When true and refund is full, restock sold inventory via RETURN',
  })
  @IsOptional()
  @IsBoolean()
  restock?: boolean;
}

export class UpdatePaymentInstructionsDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  bankName!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  accountName!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  accountNumber!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  bankCode?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  mobileMoneyProvider?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  mobileMoneyNumber?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  mobileMoneyName?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instructions?: string | null;
}

export class AdminCreateShipmentDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  carrier!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  trackingNumber!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  trackingUrl?: string;
}

export class AdminProductListQueryDto extends OffsetPaginationQueryDto {
  @ApiPropertyOptional({ description: 'Search product name, slug, or variant SKU' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class AdminOrderListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({ enum: OrderStatus })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional({ description: 'Search order number or customer email' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ description: 'ISO date lower bound (createdAt)' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: 'ISO date upper bound (createdAt)' })
  @IsOptional()
  @IsString()
  to?: string;
}

export class CreateProductOptionDto {
  @ApiProperty({ example: 'Size' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class UpdateProductOptionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class CreateProductOptionValueDto {
  @ApiProperty({ example: 'Large' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  value!: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class UpdateProductOptionValueDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  value?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class AttachVariantOptionValuesDto {
  @ApiProperty({
    type: [String],
    description: 'Replaces all VariantOptionValue links for this variant',
  })
  @IsArray()
  @IsString({ each: true })
  optionValueIds!: string[];
}

export class AdminModerateReviewDto {
  @ApiProperty({ enum: ReviewStatus })
  @IsEnum(ReviewStatus)
  status!: ReviewStatus;
}

export class AdminUpdateCustomerDto {
  @ApiProperty({ enum: UserStatus })
  @IsEnum(UserStatus)
  status!: UserStatus;
}

export class CreateCouponDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  code!: string;

  @ApiProperty({ enum: CouponType })
  @IsEnum(CouponType)
  type!: CouponType;

  @ApiProperty({ description: 'Percent or fixed amount as decimal string' })
  @IsString()
  value!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  minSubtotal?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxRedemptions?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  perUserLimit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  startsAt?: Date;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  endsAt?: Date;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateCouponDto {
  @ApiPropertyOptional({ enum: CouponType })
  @IsOptional()
  @IsEnum(CouponType)
  type?: CouponType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  value?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  minSubtotal?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxRedemptions?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  perUserLimit?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  startsAt?: Date | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Date)
  endsAt?: Date | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateShippingMethodDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty()
  @IsString()
  price!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  estimatedDaysMin?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  estimatedDaysMax?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class UpdateShippingMethodDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  price?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  estimatedDaysMin?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  estimatedDaysMax?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class CreateVariantDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sku!: string;

  @ApiProperty()
  @IsString()
  price!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  compareAtPrice?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  onHandQuantity?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  weightGrams?: number;

  @ApiPropertyOptional({ enum: VariantStatus })
  @IsOptional()
  @IsEnum(VariantStatus)
  status?: VariantStatus;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateVariantDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sku?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  price?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  compareAtPrice?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  weightGrams?: number | null;

  @ApiPropertyOptional({ enum: VariantStatus })
  @IsOptional()
  @IsEnum(VariantStatus)
  status?: VariantStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class CreateProductImageDto {
  @ApiPropertyOptional({ description: 'Preferred: attach an existing library asset' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  mediaId?: string;

  @ApiPropertyOptional({ description: 'Legacy: storage key from product-images presign' })
  @ValidateIf((o: CreateProductImageDto) => !o.mediaId)
  @IsString()
  @MinLength(1)
  storageKey?: string;

  @ApiPropertyOptional({ description: 'Legacy: public URL from product-images presign' })
  @ValidateIf((o: CreateProductImageDto) => !o.mediaId)
  @IsString()
  @MinLength(1)
  url?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  alt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  variantId?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class CreateStoreCurrencyDto {
  @ApiProperty({ example: 'GBP', description: 'ISO 4217 code' })
  @IsString()
  @MinLength(3)
  @MaxLength(3)
  code!: string;

  @ApiPropertyOptional({ example: 'British Pound' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;

  @ApiProperty({
    example: '0.790000',
    description: '1 default currency = rateFromBase units of this currency',
  })
  @IsString()
  rateFromBase!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;
}

export class UpdateStoreCurrencyDto {
  @ApiPropertyOptional({ example: 'British Pound' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string | null;

  @ApiPropertyOptional({
    example: '0.790000',
    description: '1 default currency = rateFromBase units of this currency',
  })
  @IsOptional()
  @IsString()
  rateFromBase?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;
}

export class PresignUploadDto {
  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  contentType!: string;

  @ApiProperty({ example: 'jpg' })
  @IsString()
  @MinLength(1)
  @MaxLength(16)
  extension!: string;
}

export class AdminAuditLogsQueryDto extends OffsetPaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @ApiPropertyOptional({ description: 'Filter by acting user id' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  actorUserId?: string;
}

export class AdminCustomRequestListQueryDto extends OffsetPaginationQueryDto {
  @ApiPropertyOptional({ enum: CustomRequestStatus })
  @IsOptional()
  @IsEnum(CustomRequestStatus)
  status?: CustomRequestStatus;

  @ApiPropertyOptional({ description: 'Search name, email, phone, or description' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  productId?: string;
}

export class AdminUpdateCustomRequestDto {
  @ApiPropertyOptional({ enum: CustomRequestStatus })
  @IsOptional()
  @IsEnum(CustomRequestStatus)
  status?: CustomRequestStatus;

  @ApiPropertyOptional({ description: 'Internal admin note; pass null to clear', nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(5000)
  adminNote?: string | null;
}

export class AdminReplyCustomRequestDto {
  @ApiProperty({ maxLength: 5000 })
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  body!: string;
}
