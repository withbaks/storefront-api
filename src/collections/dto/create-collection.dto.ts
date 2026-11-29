import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CollectionSortOrder,
  CollectionStatus,
} from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateCollectionDto {
  @ApiProperty({ example: 'Summer essentials' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(220)
  slug?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ enum: CollectionStatus, default: CollectionStatus.DRAFT })
  @IsOptional()
  @IsEnum(CollectionStatus)
  status?: CollectionStatus;

  @ApiPropertyOptional({ enum: CollectionSortOrder, default: CollectionSortOrder.MANUAL })
  @IsOptional()
  @IsEnum(CollectionSortOrder)
  sortOrder?: CollectionSortOrder;
}
