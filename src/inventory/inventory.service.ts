import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InventoryMovementType, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';

export type InventoryActorOpts = {
  orderId?: string;
  actorUserId?: string;
  reason?: string;
  tx?: Prisma.TransactionClient;
};

type DbClient = Prisma.TransactionClient | PrismaService;

export type InventorySnapshot = {
  variantId: string;
  onHandQuantity: number;
  reservedQuantity: number;
  availableQuantity: number;
};

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  available(onHandQuantity: number, reservedQuantity: number): number {
    return onHandQuantity - reservedQuantity;
  }

  async getSnapshot(variantId: string, tx?: DbClient): Promise<InventorySnapshot> {
    const client = tx ?? this.prisma;
    const variant = await client.productVariant.findUnique({
      where: { id: variantId },
      select: { id: true, onHandQuantity: true, reservedQuantity: true },
    });
    if (!variant) {
      throw new NotFoundException({
        code: 'VARIANT_NOT_FOUND',
        message: 'Product variant not found',
      });
    }
    return {
      variantId: variant.id,
      onHandQuantity: variant.onHandQuantity,
      reservedQuantity: variant.reservedQuantity,
      availableQuantity: this.available(variant.onHandQuantity, variant.reservedQuantity),
    };
  }

  /**
   * Conditionally increase reservedQuantity when available >= quantity.
   * Available = onHandQuantity - reservedQuantity.
   */
  async reserve(variantId: string, quantity: number, opts: InventoryActorOpts = {}) {
    this.assertPositiveQty(quantity);
    const client = opts.tx ?? this.prisma;

    const updated = await client.$executeRaw`
      UPDATE product_variants
      SET "reservedQuantity" = "reservedQuantity" + ${quantity},
          "updatedAt" = NOW()
      WHERE id = ${variantId}
        AND ("onHandQuantity" - "reservedQuantity") >= ${quantity}
    `;

    if (updated === 0) {
      const exists = await client.productVariant.findUnique({
        where: { id: variantId },
        select: { id: true },
      });
      if (!exists) {
        throw new NotFoundException({
          code: 'VARIANT_NOT_FOUND',
          message: 'Product variant not found',
        });
      }
      throw new ConflictException({
        code: 'INSUFFICIENT_STOCK',
        message: 'Insufficient available stock to reserve',
      });
    }

    return this.writeMovement(client, {
      variantId,
      type: InventoryMovementType.RESERVE,
      quantityChange: quantity,
      orderId: opts.orderId,
      actorUserId: opts.actorUserId,
      reason: opts.reason,
    });
  }

  /** Conditionally decrease reservedQuantity when reserved >= quantity. */
  async release(variantId: string, quantity: number, opts: InventoryActorOpts = {}) {
    this.assertPositiveQty(quantity);
    const client = opts.tx ?? this.prisma;

    const updated = await client.$executeRaw`
      UPDATE product_variants
      SET "reservedQuantity" = "reservedQuantity" - ${quantity},
          "updatedAt" = NOW()
      WHERE id = ${variantId}
        AND "reservedQuantity" >= ${quantity}
    `;

    if (updated === 0) {
      throw new ConflictException({
        code: 'RELEASE_FAILED',
        message: 'Cannot release more than currently reserved',
      });
    }

    return this.writeMovement(client, {
      variantId,
      type: InventoryMovementType.RELEASE,
      quantityChange: -quantity,
      orderId: opts.orderId,
      actorUserId: opts.actorUserId,
      reason: opts.reason,
    });
  }

  /**
   * Convert reservation to sale: decrease onHand and reserved by quantity.
   * Requires reservedQuantity >= quantity.
   */
  async sale(variantId: string, quantity: number, opts: InventoryActorOpts = {}) {
    this.assertPositiveQty(quantity);
    const client = opts.tx ?? this.prisma;

    const updated = await client.$executeRaw`
      UPDATE product_variants
      SET "onHandQuantity" = "onHandQuantity" - ${quantity},
          "reservedQuantity" = "reservedQuantity" - ${quantity},
          "updatedAt" = NOW()
      WHERE id = ${variantId}
        AND "reservedQuantity" >= ${quantity}
        AND "onHandQuantity" >= ${quantity}
    `;

    if (updated === 0) {
      throw new ConflictException({
        code: 'SALE_FAILED',
        message: 'Cannot convert reservation to sale for the requested quantity',
      });
    }

    return this.writeMovement(client, {
      variantId,
      type: InventoryMovementType.SALE,
      quantityChange: -quantity,
      orderId: opts.orderId,
      actorUserId: opts.actorUserId,
      reason: opts.reason,
    });
  }

  /**
   * Restock sold inventory after refund/cancel of a paid order (RETURN movement).
   */
  async returnStock(variantId: string, quantity: number, opts: InventoryActorOpts = {}) {
    this.assertPositiveQty(quantity);
    const client = opts.tx ?? this.prisma;

    const updated = await client.$executeRaw`
      UPDATE product_variants
      SET "onHandQuantity" = "onHandQuantity" + ${quantity},
          "updatedAt" = NOW()
      WHERE id = ${variantId}
    `;

    if (updated === 0) {
      throw new NotFoundException({
        code: 'VARIANT_NOT_FOUND',
        message: 'Product variant not found',
      });
    }

    return this.writeMovement(client, {
      variantId,
      type: InventoryMovementType.RETURN,
      quantityChange: quantity,
      orderId: opts.orderId,
      actorUserId: opts.actorUserId,
      reason: opts.reason ?? 'return_restock',
    });
  }

  /**
   * Adjust on-hand stock. Positive delta = RESTOCK, negative = ADJUSTMENT down.
   * Rejects adjustments that would make onHand < reserved.
   */
  async adjust(
    variantId: string,
    delta: number,
    opts: InventoryActorOpts & { type?: InventoryMovementType } = {},
  ) {
    if (delta === 0) {
      throw new BadRequestException({
        code: 'INVALID_ADJUSTMENT',
        message: 'Adjustment delta must be non-zero',
      });
    }
    const client = opts.tx ?? this.prisma;
    const movementType =
      opts.type ?? (delta > 0 ? InventoryMovementType.RESTOCK : InventoryMovementType.ADJUSTMENT);

    const updated =
      delta > 0
        ? await client.$executeRaw`
            UPDATE product_variants
            SET "onHandQuantity" = "onHandQuantity" + ${delta},
                "updatedAt" = NOW()
            WHERE id = ${variantId}
          `
        : await client.$executeRaw`
            UPDATE product_variants
            SET "onHandQuantity" = "onHandQuantity" + ${delta},
                "updatedAt" = NOW()
            WHERE id = ${variantId}
              AND "onHandQuantity" + ${delta} >= "reservedQuantity"
              AND "onHandQuantity" + ${delta} >= 0
          `;

    if (updated === 0) {
      const exists = await client.productVariant.findUnique({
        where: { id: variantId },
        select: { id: true },
      });
      if (!exists) {
        throw new NotFoundException({
          code: 'VARIANT_NOT_FOUND',
          message: 'Product variant not found',
        });
      }
      throw new ConflictException({
        code: 'ADJUSTMENT_FAILED',
        message: 'Adjustment would leave on-hand below reserved or negative',
      });
    }

    return this.writeMovement(client, {
      variantId,
      type: movementType,
      quantityChange: delta,
      orderId: opts.orderId,
      actorUserId: opts.actorUserId,
      reason: opts.reason ?? 'manual_adjustment',
    });
  }

  async listLowStock(threshold?: number) {
    type LowStockRow = {
      id: string;
      sku: string;
      productId: string;
      onHandQuantity: number;
      reservedQuantity: number;
      availableQuantity: number;
      lowStockThreshold: number;
    };

    if (threshold != null) {
      return this.prisma.$queryRaw<LowStockRow[]>`
        SELECT
          id,
          sku,
          "productId",
          "onHandQuantity",
          "reservedQuantity",
          ("onHandQuantity" - "reservedQuantity") AS "availableQuantity",
          "lowStockThreshold"
        FROM product_variants
        WHERE status = 'ACTIVE'::"VariantStatus"
          AND ("onHandQuantity" - "reservedQuantity") <= ${threshold}
        ORDER BY ("onHandQuantity" - "reservedQuantity") ASC, sku ASC
      `;
    }

    return this.prisma.$queryRaw<LowStockRow[]>`
      SELECT
        id,
        sku,
        "productId",
        "onHandQuantity",
        "reservedQuantity",
        ("onHandQuantity" - "reservedQuantity") AS "availableQuantity",
        "lowStockThreshold"
      FROM product_variants
      WHERE status = 'ACTIVE'::"VariantStatus"
        AND ("onHandQuantity" - "reservedQuantity") <= "lowStockThreshold"
      ORDER BY ("onHandQuantity" - "reservedQuantity") ASC, sku ASC
    `;
  }

  private async writeMovement(
    client: DbClient,
    input: {
      variantId: string;
      type: InventoryMovementType;
      quantityChange: number;
      orderId?: string;
      actorUserId?: string;
      reason?: string;
    },
  ) {
    const snapshot = await this.getSnapshot(input.variantId, client);
    const movement = await client.inventoryMovement.create({
      data: {
        variantId: input.variantId,
        type: input.type,
        quantityChange: input.quantityChange,
        onHandAfter: snapshot.onHandQuantity,
        reservedAfter: snapshot.reservedQuantity,
        orderId: input.orderId,
        actorUserId: input.actorUserId,
        reason: input.reason,
      },
    });
    return { movement, snapshot };
  }

  private assertPositiveQty(quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new BadRequestException({
        code: 'INVALID_QUANTITY',
        message: 'Quantity must be a positive integer',
      });
    }
  }
}
