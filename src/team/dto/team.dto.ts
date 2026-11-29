import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsStrongPassword } from '../../auth/dto/password.decorator';
import { OffsetPaginationQueryDto } from '../../common/dto/pagination.dto';

export class CreateTeamInvitationDto {
  @ApiProperty({ example: 'editor@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ description: 'Team role id to assign on accept' })
  @IsString()
  @MinLength(1)
  roleId!: string;
}

export class AcceptTeamInviteDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  token!: string;

  @ApiPropertyOptional({
    description: 'Required when the invite email has no existing account',
  })
  @IsOptional()
  @IsStrongPassword()
  password?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;
}

export class UpdateTeamMemberRoleDto {
  @ApiProperty({ description: 'New team role id' })
  @IsString()
  @MinLength(1)
  roleId!: string;
}

export class CreateTeamRoleDto {
  @ApiProperty({ example: 'Support' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({ example: 'support' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  slug?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ type: [String], description: 'Permission codes to assign' })
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  permissionCodes!: string[];
}

export class UpdateTeamRoleDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  permissionCodes?: string[];
}

export class TeamMemberActivityQueryDto extends OffsetPaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  limit?: number;
}
