import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class ApplyCouponDto {
  @ApiProperty({ example: 'SAVE10' })
  @IsString()
  @MinLength(1)
  code!: string;
}
