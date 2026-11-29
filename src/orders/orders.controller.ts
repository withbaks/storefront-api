import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { ApiSuccessResponseDto } from '../common/dto/api-response';
import { CursorPaginationQueryDto } from '../common/dto/pagination.dto';
import { IdempotencyService } from '../common/services/idempotency.service';
import { CheckoutPreviewDto } from './dto/checkout-preview.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import { RequestReturnDto } from './dto/request-return.dto';
import { OrdersService } from './orders.service';

@ApiTags('orders')
@ApiBearerAuth()
@Controller()
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('checkout/preview')
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  preview(@CurrentUser() user: AuthUser, @Body() dto: CheckoutPreviewDto) {
    return this.orders.preview(user.id, dto);
  }

  @Post('orders')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: ApiSuccessResponseDto })
  async create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateOrderDto,
    @Headers('idempotency-key') idempotencyKey: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!idempotencyKey?.trim()) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key header is required',
      });
    }
    const requestHash = this.idempotency.hashBody(dto);
    const begin = await this.idempotency.begin({
      key: idempotencyKey,
      userId: user.id,
      method: 'POST',
      path: '/orders',
      requestHash,
    });
    if (begin.kind === 'replay') {
      res.status(begin.responseCode);
      return begin.responseBody;
    }

    try {
      const order = await this.orders.create(user.id, dto);
      await this.idempotency.complete(begin.recordId, 201, order);
      res.status(201);
      return order;
    } catch (err) {
      await this.idempotency.fail(begin.recordId);
      throw err;
    }
  }

  @Get('orders')
  list(@CurrentUser() user: AuthUser, @Query() query: CursorPaginationQueryDto) {
    return this.orders.listForUser(user.id, query.cursor, query.limit);
  }

  @Get('orders/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.orders.getForUser(user.id, id);
  }

  @Post('orders/:id/cancel')
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.orders.cancel(user.id, id);
  }

  @Post('orders/:id/return')
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  requestReturn(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RequestReturnDto,
  ) {
    return this.orders.requestReturn(user.id, id, dto.reason);
  }
}
