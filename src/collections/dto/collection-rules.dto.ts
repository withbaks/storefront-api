import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CollectionMembershipKind,
  CollectionRuleColumn,
  CollectionRuleRelation,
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
  ValidateNested,
} from 'class-validator';

export class CollectionRuleInputDto {
  @ApiProperty({ enum: CollectionRuleColumn })
  @IsEnum(CollectionRuleColumn)
  column!: CollectionRuleColumn;

  @ApiProperty({ enum: CollectionRuleRelation })
  @IsEnum(CollectionRuleRelation)
  relation!: CollectionRuleRelation;

  @ApiProperty({ example: 'summer' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  condition!: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;
}

export class ReplaceCollectionRulesDto {
  @ApiPropertyOptional({
    description: 'true = match ANY rule; false = match ALL rules',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  disjunctive?: boolean;

  @ApiProperty({ type: [CollectionRuleInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CollectionRuleInputDto)
  rules!: CollectionRuleInputDto[];
}

export class CollectionMembershipInputDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  productId!: string;

  @ApiProperty({ enum: CollectionMembershipKind })
  @IsEnum(CollectionMembershipKind)
  kind!: CollectionMembershipKind;

  @ApiPropertyOptional({ default: 0, description: 'Sort position for INCLUDE rows' })
  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;
}

export class ReplaceCollectionProductsDto {
  @ApiProperty({ type: [CollectionMembershipInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CollectionMembershipInputDto)
  products!: CollectionMembershipInputDto[];
}

export class AttachCollectionImageDto {
  @ApiPropertyOptional({ description: 'Preferred: attach an existing library asset' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  mediaId?: string;

  @ApiPropertyOptional({ description: 'Legacy: storage key from collection-images presign' })
  @ValidateIf((o: AttachCollectionImageDto) => !o.mediaId)
  @IsString()
  @MinLength(1)
  storageKey?: string;

  @ApiPropertyOptional({ description: 'Legacy: public URL from collection-images presign' })
  @ValidateIf((o: AttachCollectionImageDto) => !o.mediaId)
  @IsString()
  @MinLength(1)
  url?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  alt?: string;
}
