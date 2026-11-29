import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CursorPaginationQueryDto,
  OffsetPaginationQueryDto,
  decodeCursor,
  encodeCursor,
} from '../common/dto/pagination.dto';
import { PrismaService } from '../database/prisma.service';

export type AuditListQuery = OffsetPaginationQueryDto &
  CursorPaginationQueryDto & {
    actorUserId?: string;
  };

const actorSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
} satisfies Prisma.UserSelect;

type AuditActor = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
};

type AuditRow = {
  id: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Prisma.JsonValue;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
  actor: AuditActor | null;
};

function actorName(actor: AuditActor | null): string | null {
  if (!actor) return null;
  const name = [actor.firstName, actor.lastName].filter(Boolean).join(' ').trim();
  return name || actor.email;
}

function metaString(metadata: Prisma.JsonValue, key: string): string | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const value = (metadata as Record<string, unknown>)[key];
  if (value == null) return undefined;
  return String(value);
}

function metaNumber(metadata: Prisma.JsonValue, key: string): number | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === 'number' ? value : undefined;
}

/** Human-readable summary for admin audit UI. */
export function describeAuditAction(
  action: string,
  metadata: Prisma.JsonValue,
  entityId?: string | null,
): string {
  const id = entityId ? ` (${entityId})` : '';
  const status = metaString(metadata, 'status');
  const email = metaString(metadata, 'email');
  const slug = metaString(metadata, 'slug');
  const reason = metaString(metadata, 'reason');
  const note = metaString(metadata, 'note');
  const carrier = metaString(metadata, 'carrier');
  const orderId = metaString(metadata, 'orderId');
  const delta = metaNumber(metadata, 'delta');
  const amount = metaString(metadata, 'amount') ?? metaNumber(metadata, 'amount');
  const deletedCount = metaNumber(metadata, 'deletedCount');
  const roleSlug = metaString(metadata, 'roleSlug');
  const productCount = metaNumber(metadata, 'productCount');
  const ruleCount = metaNumber(metadata, 'ruleCount');

  const descriptions: Record<string, string> = {
    'customer.update_status': status
      ? `Updated customer status to ${status}${id}`
      : `Updated customer status${id}`,
    'product.create': `Created product${id}`,
    'product.update': `Updated product${id}`,
    'product.delete': `Deleted product${id}`,
    'variant.create': `Created product variant${id}`,
    'variant.update': `Updated product variant${id}`,
    'variant.disable': `Disabled product variant${id}`,
    'variant.option_values': `Updated variant option values${id}`,
    'product_option.create': `Created product option${id}`,
    'product_option.update': `Updated product option${id}`,
    'product_option.delete': `Deleted product option${id}`,
    'product_option_value.create': `Created product option value${id}`,
    'product_option_value.update': `Updated product option value${id}`,
    'product_option_value.delete': `Deleted product option value${id}`,
    'product_image.create': `Added product image${id}`,
    'product_image.delete': `Removed product image${id}`,
    'upload.presign': `Requested upload URL${id}`,
    'category.create': `Created category${id}`,
    'category.update': `Updated category${id}`,
    'category.delete': `Deleted category${id}`,
    'tag.create': `Created tag${id}`,
    'collection.create': `Created collection${id}`,
    'collection.update': `Updated collection${id}`,
    'collection.delete': `Deleted collection${id}`,
    'collection.replace_rules':
      ruleCount != null
        ? `Replaced collection rules (${ruleCount})${id}`
        : `Replaced collection rules${id}`,
    'collection.replace_products':
      productCount != null
        ? `Replaced collection products (${productCount})${id}`
        : `Replaced collection products${id}`,
    'collection.attach_image': `Attached collection image${id}`,
    'collection.clear_image': `Cleared collection image${id}`,
    'inventory.adjust':
      delta != null
        ? `Adjusted inventory by ${delta > 0 ? '+' : ''}${delta}${reason ? ` — ${reason}` : ''}${id}`
        : `Adjusted inventory${id}`,
    'order.shipment_create': carrier
      ? `Created shipment via ${carrier}${orderId ? ` for order ${orderId}` : ''}`
      : `Created shipment${orderId ? ` for order ${orderId}` : ''}`,
    'order.status_update': status
      ? `Updated order status to ${status}${note ? ` — ${note}` : ''}${id}`
      : `Updated order status${id}`,
    'order.refund':
      amount != null
        ? `Issued refund of ${amount}${reason ? ` — ${reason}` : ''}${id}`
        : `Issued refund${id}`,
    'order.confirm_payment': `Confirmed order payment${id}`,
    'payment_instructions.update': `Updated payment instructions`,
    'coupon.create': `Created coupon${id}`,
    'coupon.update': `Updated coupon${id}`,
    'coupon.delete': `Deleted coupon${id}`,
    'currency.create': `Created currency${id}`,
    'currency.update': `Updated currency${id}`,
    'currency.set_default': `Set default currency${id}`,
    'currency.delete': `Deleted currency${id}`,
    'shipping_method.create': `Created shipping method${id}`,
    'shipping_method.update': `Updated shipping method${id}`,
    'shipping_method.delete': `Deleted shipping method${id}`,
    'review.moderate': status
      ? `Moderated review to ${status}${id}`
      : `Moderated review${id}`,
    'custom_request.update': status
      ? `Updated custom request to ${status}${id}`
      : `Updated custom request${id}`,
    'media.presign': `Requested media upload URL${id}`,
    'media.create_from_url': `Imported media from URL${id}`,
    'media.bulk_delete':
      deletedCount != null
        ? `Bulk deleted ${deletedCount} media asset(s)`
        : `Bulk deleted media assets`,
    'media.create': `Created media asset${id}`,
    'media.update': `Updated media asset${id}`,
    'media.delete': `Deleted media asset${id}`,
    'role.create': slug ? `Created role “${slug}”` : `Created role${id}`,
    'role.update': `Updated role${id}`,
    'role.delete': slug ? `Deleted role “${slug}”` : `Deleted role${id}`,
    'team.invite': email
      ? `Invited ${email}${roleSlug ? ` as ${roleSlug}` : ''}`
      : `Sent team invitation${id}`,
    'team.invite_revoke': email
      ? `Revoked invitation for ${email}`
      : `Revoked team invitation${id}`,
    'team.accept': `Accepted team invitation${id}`,
    'team.member.update_role': `Changed team member role${id}`,
    'team.member.remove': `Removed team member${id}`,
    'team.member.suspend': `Suspended team member${id}`,
    'team.member.reactivate': `Reactivated team member${id}`,
  };

  return descriptions[action] ?? formatFallbackDescription(action, entityId);
}

function formatFallbackDescription(action: string, entityId?: string | null): string {
  const readable = action
    .replace(/[._]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return entityId ? `${readable} (${entityId})` : readable;
}

function serializeAuditRow(row: AuditRow) {
  const { actor, ...rest } = row;
  return {
    ...rest,
    description: describeAuditAction(row.action, row.metadata, row.entityId),
    actorName: actorName(actor),
    actorEmail: actor?.email ?? null,
    actor: actor
      ? {
          id: actor.id,
          email: actor.email,
          firstName: actor.firstName,
          lastName: actor.lastName,
          name: actorName(actor),
        }
      : null,
  };
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(params: {
    actorUserId?: string;
    action: string;
    entityType: string;
    entityId?: string;
    metadata?: Prisma.InputJsonValue;
    ipAddress?: string;
    userAgent?: string;
  }) {
    return this.prisma.auditLog.create({
      data: {
        actorUserId: params.actorUserId,
        action: params.action,
        entityType: params.entityType,
        entityId: params.entityId,
        metadata: params.metadata,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
    });
  }

  async list(query: AuditListQuery) {
    if (query.cursor) {
      return this.listCursor(query);
    }
    return this.listOffset(query);
  }

  private actorFilter(actorUserId?: string): Prisma.AuditLogWhereInput {
    return actorUserId ? { actorUserId } : {};
  }

  private async listOffset(query: AuditListQuery) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where = this.actorFilter(query.actorUserId);
    const [total, items] = await this.prisma.$transaction([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { actor: { select: actorSelect } },
      }),
    ]);
    return {
      items: items.map(serializeAuditRow),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  private async listCursor(query: AuditListQuery) {
    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);
    const actorWhere = this.actorFilter(query.actorUserId);
    const rows = await this.prisma.auditLog.findMany({
      where: {
        ...actorWhere,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: new Date(cursor.createdAt) } },
                { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { actor: { select: actorSelect } },
    });
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const last = items[items.length - 1];
    return {
      items: items.map(serializeAuditRow),
      nextCursor: hasMore && last ? encodeCursor(last.id, last.createdAt) : null,
      hasMore,
    };
  }
}
