import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { Public } from '../common/decorators/roles.decorator';
import { ApiSuccessResponseDto } from '../common/dto/api-response';
import { JwtPayload } from '../auth/strategies/jwt.strategy';
import { CustomRequestsService } from './custom-requests.service';
import {
  CreateCustomRequestDto,
  PresignCustomRequestUploadDto,
} from './dto/create-custom-request.dto';

@ApiTags('custom-requests')
@Controller('custom-requests')
export class CustomRequestsController {
  constructor(
    private readonly customRequests: CustomRequestsService,
    private readonly jwt: JwtService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('uploads')
  @ApiCreatedResponse({ type: ApiSuccessResponseDto })
  createUpload(@Body() dto: PresignCustomRequestUploadDto) {
    return this.customRequests.createPresignedUpload(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post()
  @ApiCreatedResponse({ type: ApiSuccessResponseDto })
  async create(
    @Body() dto: CreateCustomRequestDto,
    @Req() req: Request,
    @Headers('authorization') authorization?: string,
  ) {
    const userId = await this.optionalUserId(authorization ?? req.headers.authorization);
    return this.customRequests.create(dto, userId);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':id')
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  getById(@Param('id') id: string) {
    return this.customRequests.getPublicById(id);
  }

  private async optionalUserId(authorization?: string): Promise<string | undefined> {
    if (!authorization?.startsWith('Bearer ')) return undefined;
    const token = authorization.slice('Bearer '.length).trim();
    if (!token) return undefined;
    try {
      const payload = await this.jwt.verifyAsync<JwtPayload>(token);
      if (payload?.typ !== 'access' || !payload.sub) return undefined;
      return payload.sub;
    } catch {
      return undefined;
    }
  }
}
