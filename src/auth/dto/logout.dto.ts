import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MinLength } from 'class-validator';

export class LogoutDto {
  @ApiPropertyOptional({
    description: 'Refresh token to revoke. Optional when a valid access token is provided.',
  })
  @IsOptional()
  @IsString()
  @MinLength(20)
  refreshToken?: string;
}
