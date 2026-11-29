import { BadRequestException } from '@nestjs/common';
import {
  CollectionRuleColumn,
  CollectionRuleRelation,
  ProductStatus,
} from '@prisma/client';
import { CollectionsService } from './collections.service';

describe('CollectionsService.validateRule', () => {
  const service = new CollectionsService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it('accepts TITLE CONTAINS', () => {
    expect(() =>
      service.validateRule({
        column: CollectionRuleColumn.TITLE,
        relation: CollectionRuleRelation.CONTAINS,
        condition: 'summer',
      }),
    ).not.toThrow();
  });

  it('rejects numeric column with CONTAINS', () => {
    expect(() =>
      service.validateRule({
        column: CollectionRuleColumn.PRICE,
        relation: CollectionRuleRelation.CONTAINS,
        condition: '10',
      }),
    ).toThrow(BadRequestException);
  });

  it('rejects non-numeric PRICE condition', () => {
    expect(() =>
      service.validateRule({
        column: CollectionRuleColumn.PRICE,
        relation: CollectionRuleRelation.GREATER_THAN,
        condition: 'abc',
      }),
    ).toThrow(BadRequestException);
  });

  it('accepts PRICE GREATER_THAN with numeric condition', () => {
    expect(() =>
      service.validateRule({
        column: CollectionRuleColumn.PRICE,
        relation: CollectionRuleRelation.GREATER_THAN,
        condition: '19.99',
      }),
    ).not.toThrow();
  });

  it('rejects invalid STATUS value', () => {
    expect(() =>
      service.validateRule({
        column: CollectionRuleColumn.STATUS,
        relation: CollectionRuleRelation.EQUALS,
        condition: 'LIVE',
      }),
    ).toThrow(BadRequestException);
  });

  it('accepts STATUS EQUALS ACTIVE', () => {
    expect(() =>
      service.validateRule({
        column: CollectionRuleColumn.STATUS,
        relation: CollectionRuleRelation.EQUALS,
        condition: ProductStatus.ACTIVE,
      }),
    ).not.toThrow();
  });

  it('rejects empty condition', () => {
    expect(() =>
      service.validateRule({
        column: CollectionRuleColumn.TAG,
        relation: CollectionRuleRelation.EQUALS,
        condition: '   ',
      }),
    ).toThrow(BadRequestException);
  });
});

describe('CollectionsService.resolveMemberIds', () => {
  function buildService(prisma: Record<string, unknown>) {
    return new CollectionsService(
      prisma as never,
      { del: jest.fn(), delByPrefix: jest.fn(), getJson: jest.fn(), setJson: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  it('unions rule matches with INCLUDE and subtracts EXCLUDE', async () => {
    const prisma = {
      collection: {
        findFirst: jest.fn().mockResolvedValue({
          disjunctive: false,
          rules: [
            {
              column: CollectionRuleColumn.TAG,
              relation: CollectionRuleRelation.EQUALS,
              condition: 'summer',
            },
          ],
          products: [
            { productId: 'p-include', kind: 'INCLUDE', position: 0 },
            { productId: 'p-matched', kind: 'EXCLUDE', position: 0 },
          ],
        }),
      },
      tag: {
        findFirst: jest.fn().mockResolvedValue({ id: 'tag-1' }),
      },
      product: {
        findMany: jest
          .fn()
          // first call: rule match
          .mockResolvedValueOnce([{ id: 'p-matched' }, { id: 'p-rule-only' }])
          // second call: publicOnly filter
          .mockResolvedValueOnce([
            { id: 'p-include' },
            { id: 'p-rule-only' },
          ]),
      },
    };

    const service = buildService(prisma);
    const ids = await service.resolveMemberIds('col-1', { publicOnly: true });

    expect(ids).toEqual(['p-include', 'p-rule-only']);
    expect(ids).not.toContain('p-matched');
  });

  it('manual-only collection returns INCLUDE products in position order', async () => {
    const prisma = {
      collection: {
        findFirst: jest.fn().mockResolvedValue({
          disjunctive: false,
          rules: [],
          products: [
            { productId: 'p-b', kind: 'INCLUDE', position: 1 },
            { productId: 'p-a', kind: 'INCLUDE', position: 0 },
            { productId: 'p-x', kind: 'EXCLUDE', position: 0 },
          ],
        }),
      },
      product: {
        findMany: jest.fn().mockResolvedValue([{ id: 'p-a' }, { id: 'p-b' }]),
      },
    };

    const service = buildService(prisma);
    const ids = await service.resolveMemberIds('col-1', { publicOnly: true });

    expect(ids).toEqual(['p-a', 'p-b']);
  });

  it('disjunctive OR matches any rule', async () => {
    const prisma = {
      collection: {
        findFirst: jest.fn().mockResolvedValue({
          disjunctive: true,
          rules: [
            {
              column: CollectionRuleColumn.TITLE,
              relation: CollectionRuleRelation.CONTAINS,
              condition: 'tee',
            },
            {
              column: CollectionRuleColumn.TITLE,
              relation: CollectionRuleRelation.CONTAINS,
              condition: 'hat',
            },
          ],
          products: [],
        }),
      },
      product: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ id: 'p-tee' }, { id: 'p-hat' }])
          .mockResolvedValueOnce([{ id: 'p-tee' }, { id: 'p-hat' }]),
      },
    };

    const service = buildService(prisma);
    const ids = await service.resolveMemberIds('col-1', { publicOnly: true });

    expect(ids.sort()).toEqual(['p-hat', 'p-tee']);
    const whereArg = prisma.product.findMany.mock.calls[0][0].where;
    expect(whereArg.OR).toHaveLength(2);
  });
});
