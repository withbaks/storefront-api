import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class GoogleExchangeDto {
  @ApiProperty({ description: 'One-time code from the Google OAuth callback redirect' })
  @IsString()
  @MinLength(16)
  @MaxLength(128)
  code!: string;
}
