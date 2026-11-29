import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CollectionStatus, ProductStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { CursorPaginationQueryDto, OffsetPaginationQueryDto } from '../../common/dto/pagination.dto';

export class AdminCollectionListQueryDto extends OffsetPaginationQueryDto {
  @ApiPropertyOptional({ description: 'Search title or slug' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ enum: CollectionStatus })
  @IsOptional()
  @IsEnum(CollectionStatus)
  status?: CollectionStatus;
}

export class AdminCollectionProductsQueryDto extends OffsetPaginationQueryDto {
  @ApiPropertyOptional({
    enum: ProductStatus,
    isArray: true,
    description: 'Filter resolved members by product status (admin preview)',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === '') return undefined;
    return Array.isArray(value) ? value : [value];
  })
  @IsArray()
  @IsEnum(ProductStatus, { each: true })
  status?: ProductStatus[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class ListCollectionsQueryDto extends CursorPaginationQueryDto {}

export const COLLECTION_PRODUCT_SORTS = [
  'newest',
  'price_asc',
  'price_desc',
  'name',
  'manual',
] as const;
export type CollectionProductSort = (typeof COLLECTION_PRODUCT_SORTS)[number];

export class ListCollectionProductsQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({ enum: COLLECTION_PRODUCT_SORTS })
  @IsOptional()
  @IsIn(COLLECTION_PRODUCT_SORTS)
  sort?: CollectionProductSort;

  @ApiPropertyOptional({ description: 'Display currency override' })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  currency?: string;
}

export class CreateTagDto {
  @ApiProperty({ example: 'summer' })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;
}

export class AdminTagListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  limit?: number;
}
