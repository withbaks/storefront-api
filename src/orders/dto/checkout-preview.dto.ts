import { Type } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentMethod } from '@prisma/client';
import { OrderAddressInputDto } from './create-order.dto';

export class CheckoutPreviewDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  shippingMethodId!: string;

  @ApiProperty({ type: OrderAddressInputDto })
  @ValidateNested()
  @Type(() => OrderAddressInputDto)
  shippingAddress!: OrderAddressInputDto;

  @ApiPropertyOptional({ type: OrderAddressInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => OrderAddressInputDto)
  billingAddress?: OrderAddressInputDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  customerNote?: string;

  @ApiPropertyOptional({
    description: 'Payment currency for this checkout. Defaults to BASE_CURRENCY.',
    example: 'GBP',
  })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  paymentCurrency?: string;

  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;
}
