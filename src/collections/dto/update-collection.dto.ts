import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { CollectionSortOrder, CollectionStatus } from '@prisma/client';
import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import { CreateCollectionDto } from './create-collection.dto';

export class UpdateCollectionDto extends PartialType(CreateCollectionDto) {
  @ApiPropertyOptional({ enum: CollectionStatus })
  @IsOptional()
  @IsEnum(CollectionStatus)
  status?: CollectionStatus;

  @ApiPropertyOptional({ enum: CollectionSortOrder })
  @IsOptional()
  @IsEnum(CollectionSortOrder)
  sortOrder?: CollectionSortOrder;

  @ApiPropertyOptional({
    description: 'true = match ANY rule; false = match ALL rules',
  })
  @IsOptional()
  @IsBoolean()
  disjunctive?: boolean;
}
