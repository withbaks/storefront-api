import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MediaKind } from '@prisma/client';
import { Type, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { OffsetPaginationQueryDto } from '../../common/dto/pagination.dto';

export enum MediaSort {
  NEWEST = 'newest',
  OLDEST = 'oldest',
  NAME = 'name',
  SIZE = 'size',
}

export class AdminMediaListQueryDto extends OffsetPaginationQueryDto {
  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  override pageSize?: number = 50;

  @ApiPropertyOptional({ description: 'Search filename or alt' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({
    enum: MediaKind,
    isArray: true,
    description: 'Filter by kind (repeatable or comma-separated)',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value == null || value === '') return undefined;
    const raw = Array.isArray(value) ? value : String(value).split(',');
    return raw.map((v: string) => String(v).trim().toUpperCase()).filter(Boolean);
  })
  @IsArray()
  @IsEnum(MediaKind, { each: true })
  kind?: MediaKind[];

  @ApiPropertyOptional({ enum: MediaSort, default: MediaSort.NEWEST })
  @IsOptional()
  @IsEnum(MediaSort)
  sort?: MediaSort = MediaSort.NEWEST;
}

export class PresignMediaDto {
  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  @MinLength(1)
  contentType!: string;

  @ApiProperty({ example: 'jpg' })
  @IsString()
  @MinLength(1)
  @MaxLength(16)
  extension!: string;

  @ApiPropertyOptional({ example: 'hero-banner.jpg' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  filename?: string;
}

export class RegisterMediaDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  storageKey!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  url!: string;

  @ApiProperty({ example: 'hero-banner.jpg' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename!: string;

  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  @MinLength(1)
  contentType!: string;

  @ApiProperty({ example: 162120 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  sizeBytes!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  alt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  width?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  height?: number;
}

export class MediaFromUrlDto {
  @ApiProperty({ example: 'https://example.com/image.jpg' })
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  url!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  filename?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  alt?: string;
}

export class UpdateMediaDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  alt?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename?: string;
}

export class BulkDeleteMediaDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  ids!: string[];
}
