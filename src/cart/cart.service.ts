import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ProductStatus, VariantStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { multiplyQuantity, sumDecimals, toDecimal } from '../common/utils/money';
import { CouponsService } from '../coupons/coupons.service';
import { CurrencyService } from '../currency/currency.service';
import { PrismaService } from '../database/prisma.service';
import { AddCartItemDto } from './dto/add-cart-item.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly couponsService: CouponsService,
    private readonly currency: CurrencyService,
  ) {}

  async getOrCreateCart(userId: string) {
    const existing = await this.prisma.cart.findUnique({ where: { userId } });
    if (existing) return existing;
    return this.prisma.cart.create({ data: { userId } });
  }

  async getCart(userId: string, displayCurrency?: string) {
    const cart = await this.getOrCreateCart(userId);
    return this.recalculate(cart.id, userId, { displayCurrency });
  }

  async addItem(userId: string, dto: AddCartItemDto, displayCurrency?: string) {
    const variant = await this.loadPurchasableVariant(dto.variantId);
    const available = variant.onHandQuantity - variant.reservedQuantity;
    if (available < dto.quantity) {
      throw new BadRequestException({
        code: 'INSUFFICIENT_STOCK',
        message: 'Not enough stock available for this variant',
      });
    }

    const cart = await this.getOrCreateCart(userId);
    const existing = await this.prisma.cartItem.findUnique({
      where: {
        cartId_variantId: { cartId: cart.id, variantId: variant.id },
      },
    });

    const nextQty = (existing?.quantity ?? 0) + dto.quantity;
    if (available < nextQty) {
      throw new BadRequestException({
        code: 'INSUFFICIENT_STOCK',
        message: 'Not enough stock available for this variant',
      });
    }

    await this.prisma.cartItem.upsert({
      where: {
        cartId_variantId: { cartId: cart.id, variantId: variant.id },
      },
      create: {
        cartId: cart.id,
        variantId: variant.id,
        quantity: dto.quantity,
        lastSeenUnitPrice: variant.price,
      },
      update: {
        quantity: nextQty,
        lastSeenUnitPrice: variant.price,
      },
    });

    return this.recalculate(cart.id, userId, { displayCurrency });
  }

  async updateItem(
    userId: string,
    itemId: string,
    dto: UpdateCartItemDto,
    displayCurrency?: string,
  ) {
    const cart = await this.getOrCreateCart(userId);
    const item = await this.prisma.cartItem.findFirst({
      where: { id: itemId, cartId: cart.id },
      include: { variant: true },
    });
    if (!item) {
      throw new NotFoundException({
        code: 'CART_ITEM_NOT_FOUND',
        message: 'Cart item not found',
      });
    }

    const available = item.variant.onHandQuantity - item.variant.reservedQuantity;
    if (available < dto.quantity) {
      throw new BadRequestException({
        code: 'INSUFFICIENT_STOCK',
        message: 'Not enough stock available for this variant',
      });
    }

    await this.prisma.cartItem.update({
      where: { id: item.id },
      data: {
        quantity: dto.quantity,
        lastSeenUnitPrice: item.variant.price,
      },
    });

    return this.recalculate(cart.id, userId, { displayCurrency });
  }

  async removeItem(userId: string, itemId: string, displayCurrency?: string) {
    const cart = await this.getOrCreateCart(userId);
    const item = await this.prisma.cartItem.findFirst({
      where: { id: itemId, cartId: cart.id },
    });
    if (!item) {
      throw new NotFoundException({
        code: 'CART_ITEM_NOT_FOUND',
        message: 'Cart item not found',
      });
    }
    await this.prisma.cartItem.delete({ where: { id: item.id } });
    return this.recalculate(cart.id, userId, { displayCurrency });
  }

  async clear(userId: string, displayCurrency?: string) {
    const cart = await this.getOrCreateCart(userId);
    await this.prisma.$transaction([
      this.prisma.cartItem.deleteMany({ where: { cartId: cart.id } }),
      this.prisma.cart.update({
        where: { id: cart.id },
        data: { couponId: null },
      }),
    ]);
    return this.recalculate(cart.id, userId, { displayCurrency });
  }

  async applyCoupon(userId: string, code: string, displayCurrency?: string) {
    const cart = await this.getOrCreateCart(userId);
    const preview = await this.recalculate(cart.id, userId, { skipCouponValidation: true });
    const { coupon } = await this.couponsService.validateForSubtotal(
      code,
      preview.subtotalAmountBase,
      userId,
    );

    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { couponId: coupon.id },
    });

    return this.recalculate(cart.id, userId, { displayCurrency });
  }

  async removeCoupon(userId: string, displayCurrency?: string) {
    const cart = await this.getOrCreateCart(userId);
    await this.prisma.cart.update({
      where: { id: cart.id },
      data: { couponId: null },
    });
    return this.recalculate(cart.id, userId, { displayCurrency });
  }

  /**
   * Recalculate line totals from current variant prices — never trusts client.
   * Updates lastSeenUnitPrice on each item.
   */
  async recalculate(
    cartId: string,
    userId: string,
    opts?: { skipCouponValidation?: boolean; displayCurrency?: string },
  ) {
    const displayCurrency = this.currency.resolveDisplayCurrency(opts?.displayCurrency);
    const exchangeRate = this.currency.getRate(displayCurrency);
    const baseCurrency = this.currency.getBaseCurrency();

    const cart = await this.prisma.cart.findUniqueOrThrow({
      where: { id: cartId },
      include: {
        coupon: true,
        items: {
          include: {
            variant: {
              include: {
                product: {
                  select: {
                    id: true,
                    name: true,
                    slug: true,
                    status: true,
                    deletedAt: true,
                  },
                },
                images: {
                  orderBy: { position: 'asc' },
                  take: 1,
                  select: { url: true, alt: true },
                },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    const lines = [];
    for (const item of cart.items) {
      const { variant } = item;
      const purchasable =
        variant.status === VariantStatus.ACTIVE &&
        variant.product.status === ProductStatus.ACTIVE &&
        variant.product.deletedAt == null;

      const unitPriceBase = toDecimal(variant.price);
      const lineTotalBase = multiplyQuantity(unitPriceBase, item.quantity);
      const unitPrice = this.currency.convertFromBase(unitPriceBase, displayCurrency);
      const lineTotal = this.currency.convertFromBase(lineTotalBase, displayCurrency);
      const availableQuantity = variant.onHandQuantity - variant.reservedQuantity;
      const previousPrice =
        item.lastSeenUnitPrice != null ? toDecimal(item.lastSeenUnitPrice) : null;
      const priceChanged = previousPrice != null && !previousPrice.equals(unitPriceBase);

      if (previousPrice == null || priceChanged) {
        await this.prisma.cartItem.update({
          where: { id: item.id },
          data: { lastSeenUnitPrice: unitPriceBase },
        });
      }

      lines.push({
        id: item.id,
        variantId: variant.id,
        quantity: item.quantity,
        unitPriceBase: unitPriceBase.toFixed(2),
        lineTotalBase: lineTotalBase.toFixed(2),
        unitPrice: unitPrice.toFixed(2),
        lineTotal: lineTotal.toFixed(2),
        availableQuantity,
        purchasable,
        sku: variant.sku,
        title: variant.title,
        product: {
          id: variant.product.id,
          name: variant.product.name,
          slug: variant.product.slug,
        },
        image: variant.images[0] ?? null,
        priceChanged,
      });
    }

    const subtotalBase = sumDecimals(lines.map((l) => l.lineTotalBase));
    let discountBase = new Decimal(0);
    let couponPayload: {
      id: string;
      code: string;
      type: string;
      value: string;
    } | null = null;
    let couponError: string | null = null;

    if (cart.coupon) {
      try {
        if (!opts?.skipCouponValidation) {
          await this.couponsService.assertValid(cart.coupon, subtotalBase, userId);
        }
        discountBase = this.couponsService.computeDiscount(cart.coupon, subtotalBase);
        couponPayload = {
          id: cart.coupon.id,
          code: cart.coupon.code,
          type: cart.coupon.type,
          value: cart.coupon.value.toFixed(2),
        };
      } catch (err) {
        couponError = err instanceof Error ? err.message : 'Coupon is no longer valid';
        await this.prisma.cart.update({
          where: { id: cart.id },
          data: { couponId: null },
        });
        couponPayload = null;
        discountBase = new Decimal(0);
      }
    }

    const totalBase = Decimal.max(subtotalBase.minus(discountBase), new Decimal(0));
    const subtotal = this.currency.convertFromBase(subtotalBase, displayCurrency);
    const discount = this.currency.convertFromBase(discountBase, displayCurrency);
    const total = this.currency.convertFromBase(totalBase, displayCurrency);

    return {
      id: cart.id,
      items: lines,
      itemCount: lines.reduce((n, l) => n + l.quantity, 0),
      currency: displayCurrency,
      baseCurrency,
      exchangeRate: exchangeRate.toFixed(6),
      subtotalAmount: subtotal.toFixed(2),
      discountAmount: discount.toFixed(2),
      totalAmount: total.toFixed(2),
      subtotalAmountBase: subtotalBase.toFixed(2),
      discountAmountBase: discountBase.toFixed(2),
      totalAmountBase: totalBase.toFixed(2),
      coupon: couponPayload,
      couponError,
    };
  }

  private async loadPurchasableVariant(variantId: string) {
    const variant = await this.prisma.productVariant.findUnique({
      where: { id: variantId },
      include: {
        product: {
          select: { id: true, status: true, deletedAt: true },
        },
      },
    });
    if (
      !variant ||
      variant.status !== VariantStatus.ACTIVE ||
      variant.product.deletedAt ||
      variant.product.status !== ProductStatus.ACTIVE
    ) {
      throw new BadRequestException({
        code: 'VARIANT_NOT_PURCHASABLE',
        message: 'Variant is not available for purchase',
      });
    }
    return variant;
  }
}
