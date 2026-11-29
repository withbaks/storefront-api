import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class RefreshDto {
  @ApiProperty({ description: 'Refresh token issued at login/register' })
  @IsString()
  @MinLength(20)
  refreshToken!: string;
}
