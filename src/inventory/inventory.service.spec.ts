import { InventoryMovementType } from '@prisma/client';
import { InventoryService } from './inventory.service';

describe('InventoryService', () => {
  describe('available', () => {
    it('computes available as onHand minus reserved', () => {
      const service = new InventoryService({} as never);
      expect(service.available(10, 3)).toBe(7);
      expect(service.available(5, 5)).toBe(0);
    });
  });

  describe('returnStock', () => {
    it('increments onHand and writes a RETURN movement', async () => {
      const executeRaw = jest.fn().mockResolvedValue(1);
      const findUnique = jest.fn().mockResolvedValue({
        id: 'v1',
        onHandQuantity: 12,
        reservedQuantity: 0,
      });
      const create = jest.fn().mockResolvedValue({
        id: 'm1',
        type: InventoryMovementType.RETURN,
      });
      const prisma = {
        $executeRaw: executeRaw,
        productVariant: { findUnique },
        inventoryMovement: { create },
      };
      const service = new InventoryService(prisma as never);

      const result = await service.returnStock('v1', 2, {
        orderId: 'o1',
        reason: 'refund_restock',
      });

      expect(executeRaw).toHaveBeenCalled();
      expect(create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          variantId: 'v1',
          type: InventoryMovementType.RETURN,
          quantityChange: 2,
          orderId: 'o1',
          reason: 'refund_restock',
        }),
      });
      expect(result.snapshot.availableQuantity).toBe(12);
    });
  });
});
