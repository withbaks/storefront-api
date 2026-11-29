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
import { Roles } from '../common/decorators/roles.decorator';
import { AuditService } from '../admin/audit.service';
import {
  AdminMediaListQueryDto,
  BulkDeleteMediaDto,
  MediaFromUrlDto,
  PresignMediaDto,
  RegisterMediaDto,
  UpdateMediaDto,
} from './dto/media.dto';
import { MediaService } from './media.service';

@ApiTags('admin-media')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/media')
export class AdminMediaController {
  constructor(
    private readonly media: MediaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermissions('media.read')
  list(@Query() query: AdminMediaListQueryDto) {
    return this.media.list(query);
  }

  @Post('presign')
  @RequirePermissions('media.write')
  async presign(
    @CurrentUser() user: AuthUser,
    @Body() dto: PresignMediaDto,
    @Req() req: Request,
  ) {
    const result = await this.media.presign(dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'media.presign',
      entityType: 'MediaAsset',
      entityId: result.storageKey,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return result;
  }

  @Post('from-url')
  @HttpCode(201)
  @RequirePermissions('media.write')
  async fromUrl(
    @CurrentUser() user: AuthUser,
    @Body() dto: MediaFromUrlDto,
    @Req() req: Request,
  ) {
    const asset = await this.media.createFromUrl(dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'media.create_from_url',
      entityType: 'MediaAsset',
      entityId: asset.id,
      metadata: { sourceUrl: dto.url },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return asset;
  }

  @Post('bulk-delete')
  @RequirePermissions('media.write')
  async bulkDelete(
    @CurrentUser() user: AuthUser,
    @Body() dto: BulkDeleteMediaDto,
    @Req() req: Request,
  ) {
    const result = await this.media.bulkDelete(dto.ids);
    await this.audit.log({
      actorUserId: user.id,
      action: 'media.bulk_delete',
      entityType: 'MediaAsset',
      entityId: result.deleted[0] ?? dto.ids[0],
      metadata: {
        deletedCount: result.deleted.length,
        failedCount: result.failed.length,
      },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return result;
  }

  @Post()
  @HttpCode(201)
  @RequirePermissions('media.write')
  async register(
    @CurrentUser() user: AuthUser,
    @Body() dto: RegisterMediaDto,
    @Req() req: Request,
  ) {
    const asset = await this.media.register(dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'media.create',
      entityType: 'MediaAsset',
      entityId: asset.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return asset;
  }

  @Get(':id')
  @RequirePermissions('media.read')
  getOne(@Param('id') id: string) {
    return this.media.getById(id);
  }

  @Patch(':id')
  @RequirePermissions('media.write')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateMediaDto,
    @Req() req: Request,
  ) {
    const asset = await this.media.update(id, dto);
    await this.audit.log({
      actorUserId: user.id,
      action: 'media.update',
      entityType: 'MediaAsset',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return asset;
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('media.write')
  async delete(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    await this.media.delete(id);
    await this.audit.log({
      actorUserId: user.id,
      action: 'media.delete',
      entityType: 'MediaAsset',
      entityId: id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
}
