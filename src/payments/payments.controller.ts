import { Controller, Get, Headers, Param, Post, Req, Res, HttpCode } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import { SkipThrottle } from '@nestjs/throttler';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/roles.decorator';
import { ApiSuccessResponseDto } from '../common/dto/api-response';
import { PaymentsService } from './payments.service';

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @ApiBearerAuth()
  @Post('orders/:id/payments')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: ApiSuccessResponseDto })
  @ApiOkResponse({ type: ApiSuccessResponseDto })
  async initiate(
    @CurrentUser() user: AuthUser,
    @Param('id') orderId: string,
    @Headers('idempotency-key') idempotencyKey: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.payments.initiate(user, orderId, idempotencyKey);
    res.status(result.status);
    return result.body;
  }

  @ApiBearerAuth()
  @Get('payments/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.payments.getForUser(user.id, id);
  }

  @ApiBearerAuth()
  @Get('orders/:id/payment-instructions')
  orderInstructions(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.payments.getOrderPaymentInstructions(user.id, id);
  }

  @Public()
  @SkipThrottle()
  @Post('webhooks/payments/paystack')
  @HttpCode(200)
  async paystackWebhook(
    @Req() req: Request & { body: Buffer; rawBody?: Buffer },
    @Headers('x-paystack-signature') signature: string,
  ) {
    const raw = req.rawBody ?? (Buffer.isBuffer(req.body) ? req.body : Buffer.from(''));
    const result = await this.payments.handlePaystackWebhook(raw, signature ?? '');
    await this.payments.afterWebhookPaid(result);
    return result;
  }
}
