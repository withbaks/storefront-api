import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Body,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { DisplayCurrency } from '../common/decorators/display-currency.decorator';
import { CartService } from './cart.service';
import { AddCartItemDto } from './dto/add-cart-item.dto';
import { ApplyCouponDto } from './dto/apply-coupon.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';

@ApiTags('cart')
@ApiBearerAuth()
@Controller('cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @ApiOperation({ summary: 'Get cart with server-recalculated prices' })
  @ApiQuery({ name: 'currency', required: false })
  @ApiHeader({ name: 'Accept-Currency', required: false })
  getCart(@CurrentUser() user: AuthUser, @DisplayCurrency() currency?: string) {
    return this.cartService.getCart(user.id, currency);
  }

  @Post('items')
  addItem(
    @CurrentUser() user: AuthUser,
    @Body() dto: AddCartItemDto,
    @DisplayCurrency() currency?: string,
  ) {
    return this.cartService.addItem(user.id, dto, currency);
  }

  @Patch('items/:itemId')
  updateItem(
    @CurrentUser() user: AuthUser,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateCartItemDto,
    @DisplayCurrency() currency?: string,
  ) {
    return this.cartService.updateItem(user.id, itemId, dto, currency);
  }

  @Delete('items/:itemId')
  @HttpCode(HttpStatus.OK)
  removeItem(
    @CurrentUser() user: AuthUser,
    @Param('itemId') itemId: string,
    @DisplayCurrency() currency?: string,
  ) {
    return this.cartService.removeItem(user.id, itemId, currency);
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  clear(@CurrentUser() user: AuthUser, @DisplayCurrency() currency?: string) {
    return this.cartService.clear(user.id, currency);
  }

  @Post('coupon')
  applyCoupon(
    @CurrentUser() user: AuthUser,
    @Body() dto: ApplyCouponDto,
    @DisplayCurrency() currency?: string,
  ) {
    return this.cartService.applyCoupon(user.id, dto.code, currency);
  }

  @Delete('coupon')
  @HttpCode(HttpStatus.OK)
  removeCoupon(@CurrentUser() user: AuthUser, @DisplayCurrency() currency?: string) {
    return this.cartService.removeCoupon(user.id, currency);
  }
}
