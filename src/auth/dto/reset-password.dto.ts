import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';
import { IsStrongPassword } from './password.decorator';

export class ResetPasswordDto {
  @ApiProperty({ description: 'One-time password reset token from email' })
  @IsString()
  @MinLength(20)
  token!: string;

  @IsStrongPassword()
  password!: string;
}
