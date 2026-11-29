import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { ProductStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CreateDefaultVariantDto, CreateProductDto } from './create-product.dto';

export class UpdateProductDto extends PartialType(
  OmitType(CreateProductDto, [
    'defaultVariant',
    'additionalVariants',
    'categoryId',
    'tags',
  ] as const),
) {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ enum: ProductStatus })
  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

  @ApiPropertyOptional({
    description:
      'Category id to assign. Pass null or empty string to clear. Create categories via POST /admin/categories.',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @IsString()
  @MinLength(1)
  categoryId?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'Replace product tags with these names (upserted). Pass [] to clear.',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ type: CreateDefaultVariantDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateDefaultVariantDto)
  defaultVariant?: CreateDefaultVariantDto;
}
