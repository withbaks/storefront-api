import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Request } from 'express';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Public, Roles } from '../common/decorators/roles.decorator';
import { OffsetPaginationQueryDto } from '../common/dto/pagination.dto';
import {
  AcceptTeamInviteDto,
  CreateTeamInvitationDto,
  CreateTeamRoleDto,
  TeamMemberActivityQueryDto,
  UpdateTeamMemberRoleDto,
  UpdateTeamRoleDto,
} from './dto/team.dto';
import { TeamService } from './team.service';

@ApiTags('admin-team')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class TeamAdminController {
  constructor(private readonly team: TeamService) {}

  // ── Permissions ────────────────────────────────────────────────────────────

  @Get('permissions')
  @RequirePermissions('roles.read')
  listPermissions() {
    return this.team.listPermissions();
  }

  // ── Roles ──────────────────────────────────────────────────────────────────

  @Get('roles')
  @RequirePermissions('roles.read')
  listRoles() {
    return this.team.listRoles();
  }

  @Get('roles/:id')
  @RequirePermissions('roles.read')
  getRole(@Param('id') id: string) {
    return this.team.getRole(id);
  }

  @Post('roles')
  @RequirePermissions('roles.write')
  createRole(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateTeamRoleDto,
    @Req() req: Request,
  ) {
    return this.team.createRole(dto, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Patch('roles/:id')
  @RequirePermissions('roles.write')
  updateRole(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateTeamRoleDto,
    @Req() req: Request,
  ) {
    return this.team.updateRole(id, dto, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Delete('roles/:id')
  @RequirePermissions('roles.write')
  deleteRole(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.team.deleteRole(id, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  // ── Invitations ────────────────────────────────────────────────────────────

  @Get('team/invitations')
  @RequirePermissions('team.read')
  listInvitations() {
    return this.team.listInvitations();
  }

  @Post('team/invitations')
  @RequirePermissions('team.write')
  createInvitation(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateTeamInvitationDto,
    @Req() req: Request,
  ) {
    return this.team.createInvitation(dto, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Delete('team/invitations/:id')
  @RequirePermissions('team.write')
  revokeInvitation(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.team.revokeInvitation(id, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  // ── Members ────────────────────────────────────────────────────────────────

  @Get('team/members')
  @RequirePermissions('team.read')
  listMembers(@Query() query: OffsetPaginationQueryDto) {
    return this.team.listMembers(query);
  }

  @Get('team/members/:id')
  @RequirePermissions('team.read')
  getMember(@Param('id') id: string) {
    return this.team.getMember(id);
  }

  @Patch('team/members/:id')
  @RequirePermissions('team.write')
  updateMemberRole(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateTeamMemberRoleDto,
    @Req() req: Request,
  ) {
    return this.team.updateMemberRole(id, dto, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Delete('team/members/:id')
  @RequirePermissions('team.write')
  removeMember(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.team.removeMember(id, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('team/members/:id/suspend')
  @HttpCode(200)
  @RequirePermissions('team.write')
  suspendMember(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.team.suspendMember(id, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('team/members/:id/reactivate')
  @HttpCode(200)
  @RequirePermissions('team.write')
  reactivateMember(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.team.reactivateMember(id, user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Get('team/members/:id/activity')
  @RequirePermissions('team.read')
  memberActivity(@Param('id') id: string, @Query() query: TeamMemberActivityQueryDto) {
    return this.team.memberActivity(id, query);
  }
}

@ApiTags('auth')
@Controller('auth/team')
export class TeamAuthController {
  constructor(private readonly team: TeamService) {}

  @Public()
  @Post('accept-invite')
  @HttpCode(200)
  acceptInvite(@Body() dto: AcceptTeamInviteDto) {
    return this.team.acceptInvitation(dto);
  }
}
