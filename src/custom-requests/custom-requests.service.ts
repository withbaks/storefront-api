import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CustomRequestStatus,
  Prisma,
  ProductStatus,
  Role,
  UserStatus,
} from '@prisma/client';
import { Env } from '../config/env.validation';
import { OffsetPaginationQueryDto } from '../common/dto/pagination.dto';
import { PrismaService } from '../database/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import { StorageService } from '../storage/storage.service';
import { CreateCustomRequestDto } from './dto/create-custom-request.dto';

const STATUS_TRANSITIONS: Record<CustomRequestStatus, CustomRequestStatus[]> = {
  NEW: [CustomRequestStatus.IN_REVIEW, CustomRequestStatus.CONTACTED, CustomRequestStatus.CLOSED, CustomRequestStatus.SPAM],
  IN_REVIEW: [
    CustomRequestStatus.CONTACTED,
    CustomRequestStatus.CLOSED,
    CustomRequestStatus.SPAM,
  ],
  CONTACTED: [
    CustomRequestStatus.CLOSED,
    CustomRequestStatus.SPAM,
    CustomRequestStatus.IN_REVIEW,
  ],
  CLOSED: [CustomRequestStatus.IN_REVIEW],
  SPAM: [CustomRequestStatus.IN_REVIEW, CustomRequestStatus.CLOSED],
};

export type AdminCustomRequestListQuery = OffsetPaginationQueryDto & {
  status?: CustomRequestStatus;
  q?: string;
  productId?: string;
};

@Injectable()
export class CustomRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly jobs: JobsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async createPresignedUpload(params: { contentType: string; extension: string }) {
    return this.storage.createCustomRequestImageUpload(params);
  }

  async create(dto: CreateCustomRequestDto, userId?: string) {
    const email = dto.email?.trim().toLowerCase() || null;
    const phone = dto.phone?.trim() || null;
    const description = dto.description?.trim() || null;
    const images = dto.images ?? [];
    const quantity =
      dto.quantity !== undefined && dto.quantity !== null ? Number(dto.quantity) : null;

    if (!email && !phone) {
      throw new BadRequestException({
        code: 'CUSTOM_REQUEST_CONTACT_REQUIRED',
        message: 'Provide at least one of email or phone',
      });
    }

    if (!description && images.length === 0) {
      throw new BadRequestException({
        code: 'CUSTOM_REQUEST_EMPTY',
        message: 'Provide a description and/or at least one image',
      });
    }

    let productId: string | null = null;
    if (dto.productId) {
      const product = await this.prisma.product.findFirst({
        where: {
          id: dto.productId,
          status: ProductStatus.ACTIVE,
          deletedAt: null,
        },
        select: { id: true, name: true, slug: true },
      });
      if (!product) {
        throw new NotFoundException({
          code: 'PRODUCT_NOT_FOUND',
          message: 'Product not found',
        });
      }
      productId = product.id;

      if (!quantity || !Number.isInteger(quantity) || quantity < 1) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'Quantity is required when a product is selected',
        });
      }
    }

    for (const image of images) {
      this.storage.assertCustomRequestStorageKey(image.storageKey);
    }

    const request = await this.prisma.customRequest.create({
      data: {
        name: dto.name.trim(),
        email,
        phone,
        description,
        quantity: productId ? quantity : quantity && quantity >= 1 ? quantity : null,
        productId,
        userId: userId ?? null,
        images: {
          create: images.map((img, index) => ({
            storageKey: img.storageKey,
            url: img.url,
            position: img.position ?? index,
          })),
        },
      },
      include: this.publicInclude(),
    });

    await this.notifyAdmin(
      request.id,
      request.name,
      email,
      phone,
      productId,
      request.quantity,
      images.length,
    );

    return this.toPublic(request);
  }

  async getPublicById(id: string) {
    const request = await this.prisma.customRequest.findUnique({
      where: { id },
      include: this.publicInclude(),
    });
    if (!request) {
      throw new NotFoundException({
        code: 'CUSTOM_REQUEST_NOT_FOUND',
        message: 'Custom request not found',
      });
    }
    return this.toPublic(request);
  }

  async listAdmin(query: AdminCustomRequestListQuery) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.CustomRequestWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }
    if (query.productId) {
      where.productId = query.productId;
    }
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [total, items] = await this.prisma.$transaction([
      this.prisma.customRequest.count({ where }),
      this.prisma.customRequest.findMany({
        where,
        include: this.adminInclude(),
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return {
      items: items.map((item) => this.toAdmin(item)),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async getAdminById(id: string) {
    const request = await this.prisma.customRequest.findUnique({
      where: { id },
      include: this.adminInclude(),
    });
    if (!request) {
      throw new NotFoundException({
        code: 'CUSTOM_REQUEST_NOT_FOUND',
        message: 'Custom request not found',
      });
    }
    return this.toAdmin(request);
  }

  async updateAdmin(
    id: string,
    dto: { status?: CustomRequestStatus; adminNote?: string | null },
  ) {
    const existing = await this.prisma.customRequest.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException({
        code: 'CUSTOM_REQUEST_NOT_FOUND',
        message: 'Custom request not found',
      });
    }

    if (dto.status && dto.status !== existing.status) {
      const allowed = STATUS_TRANSITIONS[existing.status] ?? [];
      if (!allowed.includes(dto.status)) {
        throw new BadRequestException({
          code: 'INVALID_STATUS_TRANSITION',
          message: `Cannot transition from ${existing.status} to ${dto.status}`,
        });
      }
    }

    const updated = await this.prisma.customRequest.update({
      where: { id },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.adminNote !== undefined ? { adminNote: dto.adminNote } : {}),
      },
      include: this.adminInclude(),
    });

    return this.toAdmin(updated);
  }

  async replyAdmin(id: string, body: string, actorUserId?: string) {
    const existing = await this.prisma.customRequest.findUnique({
      where: { id },
      include: {
        product: { select: { id: true, name: true, slug: true, status: true } },
      },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'CUSTOM_REQUEST_NOT_FOUND',
        message: 'Custom request not found',
      });
    }

    const email = existing.email?.trim() || null;
    if (!email) {
      throw new BadRequestException({
        code: 'CUSTOM_REQUEST_EMAIL_REQUIRED',
        message: 'This request has no email address to reply to',
      });
    }

    const trimmedBody = body.trim();
    if (!trimmedBody) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Reply body is required',
      });
    }

    const shouldMarkContacted =
      existing.status === CustomRequestStatus.NEW ||
      existing.status === CustomRequestStatus.IN_REVIEW;

    await this.prisma.$transaction(async (tx) => {
      await tx.customRequestReply.create({
        data: {
          customRequestId: id,
          body: trimmedBody,
          sentByUserId: actorUserId ?? null,
        },
      });

      if (shouldMarkContacted) {
        await tx.customRequest.update({
          where: { id },
          data: { status: CustomRequestStatus.CONTACTED },
        });
      }
    });

    await this.jobs.enqueueEmail({
      to: email,
      subject: `Re: your quote request`,
      template: 'custom-request-reply',
      context: {
        requestId: id,
        name: existing.name,
        body: trimmedBody,
        productName: existing.product?.name ?? '',
        quantity:
          existing.quantity !== null && existing.quantity !== undefined
            ? String(existing.quantity)
            : '',
      },
    });

    return this.getAdminById(id);
  }

  private publicInclude() {
    return {
      images: { orderBy: { position: 'asc' as const } },
      product: { select: { id: true, name: true, slug: true, status: true } },
    };
  }

  private adminInclude() {
    return {
      images: { orderBy: { position: 'asc' as const } },
      product: { select: { id: true, name: true, slug: true, status: true } },
      user: { select: { id: true, email: true, firstName: true, lastName: true } },
      replies: {
        orderBy: { createdAt: 'desc' as const },
        include: {
          sentBy: {
            select: { id: true, email: true, firstName: true, lastName: true },
          },
        },
      },
    };
  }

  private toPublic(
    request: Prisma.CustomRequestGetPayload<{ include: ReturnType<CustomRequestsService['publicInclude']> }>,
  ) {
    return {
      id: request.id,
      productId: request.productId,
      product: request.product,
      name: request.name,
      email: request.email,
      phone: request.phone,
      description: request.description,
      quantity: request.quantity,
      status: request.status,
      images: request.images.map((img) => ({
        id: img.id,
        storageKey: img.storageKey,
        url: img.url,
        position: img.position,
      })),
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    };
  }

  private toAdmin(
    request: Prisma.CustomRequestGetPayload<{ include: ReturnType<CustomRequestsService['adminInclude']> }>,
  ) {
    const publicShape = this.toPublic(
      request as unknown as Prisma.CustomRequestGetPayload<{
        include: ReturnType<CustomRequestsService['publicInclude']>;
      }>,
    );
    return {
      ...publicShape,
      userId: request.userId,
      user: request.user,
      adminNote: request.adminNote,
      replies: request.replies.map((reply) => ({
        id: reply.id,
        body: reply.body,
        createdAt: reply.createdAt,
        sentByUserId: reply.sentByUserId,
        sentBy: reply.sentBy,
      })),
    };
  }

  private async notifyAdmin(
    requestId: string,
    name: string,
    email: string | null,
    phone: string | null,
    productId: string | null,
    quantity: number | null,
    imageCount: number,
  ): Promise<void> {
    const configured = this.config.get('CUSTOM_REQUEST_NOTIFY_EMAIL', { infer: true });
    let to = configured?.trim() || null;
    if (!to) {
      const admin = await this.prisma.user.findFirst({
        where: { role: Role.ADMIN, deletedAt: null, status: UserStatus.ACTIVE },
        orderBy: { createdAt: 'asc' },
        select: { email: true },
      });
      to = admin?.email ?? null;
    }
    if (!to) return;

    await this.jobs.enqueueEmail({
      to,
      subject: `New custom request from ${name}`,
      template: 'custom-request-notify',
      context: {
        requestId,
        name,
        email: email ?? '',
        phone: phone ?? '',
        productId: productId ?? '',
        quantity: quantity !== null && quantity !== undefined ? String(quantity) : '',
        imageCount: String(imageCount),
        standalone: productId ? 'false' : 'true',
      },
    });
  }
}
