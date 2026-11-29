import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MediaKind, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { extname, basename } from 'path';
import { PrismaService } from '../database/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  AdminMediaListQueryDto,
  MediaFromUrlDto,
  MediaSort,
  PresignMediaDto,
  RegisterMediaDto,
  UpdateMediaDto,
} from './dto/media.dto';

type MediaWithRefs = Prisma.MediaAssetGetPayload<{
  include: {
    productImages: {
      select: {
        id: true;
        productId: true;
        product: { select: { id: true; name: true } };
      };
    };
    collections: {
      select: { id: true; title: true };
    };
  };
}>;

export type MediaReference = {
  type: 'product' | 'collection';
  id: string;
  label: string;
};

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async list(query: AdminMediaListQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;
    const where: Prisma.MediaAssetWhereInput = {};

    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { filename: { contains: q, mode: 'insensitive' } },
        { alt: { contains: q, mode: 'insensitive' } },
      ];
    }
    if (query.kind?.length) {
      where.kind = { in: query.kind };
    }

    const orderBy = this.resolveOrderBy(query.sort ?? MediaSort.NEWEST);

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.mediaAsset.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: this.refsInclude(),
      }),
      this.prisma.mediaAsset.count({ where }),
    ]);

    return {
      items: rows.map((row) => this.mapAsset(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize) || 0,
    };
  }

  async getById(id: string) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: this.refsInclude(),
    });
    if (!asset) {
      throw new NotFoundException({
        code: 'MEDIA_NOT_FOUND',
        message: 'Media asset not found',
      });
    }
    return this.mapAsset(asset);
  }

  async presign(dto: PresignMediaDto) {
    return this.storage.createMediaUpload({
      contentType: dto.contentType,
      extension: dto.extension,
    });
  }

  async register(dto: RegisterMediaDto) {
    this.storage.assertMediaStorageKey(dto.storageKey);
    if (dto.sizeBytes > this.storage.getMaxUploadBytes()) {
      throw new BadRequestException({
        code: 'FILE_TOO_LARGE',
        message: `File exceeds maximum size of ${this.storage.getMaxUploadBytes()} bytes`,
      });
    }

    const contentType = dto.contentType.trim().toLowerCase();
    const { kind, extension } = this.deriveKindAndExtension(contentType, dto.filename);

    const existing = await this.prisma.mediaAsset.findUnique({
      where: { storageKey: dto.storageKey },
      include: this.refsInclude(),
    });
    if (existing) {
      return this.mapAsset(existing);
    }

    const asset = await this.prisma.mediaAsset.create({
      data: {
        filename: dto.filename.trim(),
        url: dto.url,
        storageKey: dto.storageKey,
        contentType,
        kind,
        extension,
        sizeBytes: dto.sizeBytes,
        alt: dto.alt?.trim() || null,
        width: dto.width ?? null,
        height: dto.height ?? null,
      },
      include: this.refsInclude(),
    });
    return this.mapAsset(asset);
  }

  async createFromUrl(dto: MediaFromUrlDto) {
    let response: Response;
    try {
      response = await fetch(dto.url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new BadRequestException({
        code: 'MEDIA_FETCH_FAILED',
        message: 'Unable to fetch the provided URL',
      });
    }

    if (!response.ok) {
      throw new BadRequestException({
        code: 'MEDIA_FETCH_FAILED',
        message: `Remote URL returned HTTP ${response.status}`,
      });
    }

    const contentTypeHeader = (response.headers.get('content-type') ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const contentLength = Number(response.headers.get('content-length') ?? 0);
    if (contentLength > 0 && contentLength > this.storage.getMaxUploadBytes()) {
      throw new BadRequestException({
        code: 'FILE_TOO_LARGE',
        message: `File exceeds maximum size of ${this.storage.getMaxUploadBytes()} bytes`,
      });
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > this.storage.getMaxUploadBytes()) {
      throw new BadRequestException({
        code: 'FILE_TOO_LARGE',
        message: `File exceeds maximum size of ${this.storage.getMaxUploadBytes()} bytes`,
      });
    }

    const filename =
      dto.filename?.trim() ||
      this.filenameFromUrl(dto.url) ||
      `download-${randomUUID().slice(0, 8)}`;
    const contentType = contentTypeHeader || this.guessContentType(filename);
    const { kind, extension } = this.deriveKindAndExtension(contentType, filename);
    const storageKey = `media/${randomUUID()}.${extension}`;

    await this.storage.putObject({
      storageKey,
      body: buffer,
      contentType,
    });

    const publicUrl = await this.storage.resolveReadUrl(storageKey);
    const asset = await this.prisma.mediaAsset.create({
      data: {
        filename: filename.includes('.') ? filename : `${filename}.${extension}`,
        url: publicUrl,
        storageKey,
        contentType,
        kind,
        extension,
        sizeBytes: buffer.byteLength,
        alt: dto.alt?.trim() || null,
      },
      include: this.refsInclude(),
    });
    return this.mapAsset(asset);
  }

  async update(id: string, dto: UpdateMediaDto) {
    await this.assertExists(id);
    const data: Prisma.MediaAssetUpdateInput = {};
    if (dto.alt !== undefined) data.alt = dto.alt;
    if (dto.filename !== undefined) data.filename = dto.filename.trim();
    const asset = await this.prisma.mediaAsset.update({
      where: { id },
      data,
      include: this.refsInclude(),
    });
    return this.mapAsset(asset);
  }

  async delete(id: string) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: this.refsInclude(),
    });
    if (!asset) {
      throw new NotFoundException({
        code: 'MEDIA_NOT_FOUND',
        message: 'Media asset not found',
      });
    }
    const refs = this.buildReferences(asset);
    if (refs.length > 0) {
      throw new ConflictException({
        code: 'MEDIA_IN_USE',
        message: 'Media asset is still referenced and cannot be deleted',
        details: { referenceCount: refs.length, references: refs },
      });
    }
    await this.prisma.mediaAsset.delete({ where: { id } });
    await this.storage.deleteObject(asset.storageKey).catch(() => undefined);
    return { id };
  }

  async bulkDelete(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    const deleted: string[] = [];
    const failed: { id: string; code: string }[] = [];

    for (const id of uniqueIds) {
      try {
        await this.delete(id);
        deleted.push(id);
      } catch (err) {
        const code =
          err instanceof ConflictException
            ? 'MEDIA_IN_USE'
            : err instanceof NotFoundException
              ? 'MEDIA_NOT_FOUND'
              : 'MEDIA_DELETE_FAILED';
        failed.push({ id, code });
      }
    }

    return { deleted, failed };
  }

  /** Resolve a library asset, or find/create one from legacy storage fields. */
  async resolveForAttach(params: {
    mediaId?: string;
    storageKey?: string;
    url?: string;
    alt?: string;
    assertLegacyPrefix?: 'products' | 'collections';
  }): Promise<{
    mediaId: string;
    storageKey: string;
    url: string;
    alt: string | null;
    width: number | null;
    height: number | null;
  }> {
    if (params.mediaId) {
      const asset = await this.prisma.mediaAsset.findUnique({ where: { id: params.mediaId } });
      if (!asset) {
        throw new NotFoundException({
          code: 'MEDIA_NOT_FOUND',
          message: 'Media asset not found',
        });
      }
      return {
        mediaId: asset.id,
        storageKey: asset.storageKey,
        url: asset.url,
        alt: params.alt !== undefined ? params.alt : asset.alt,
        width: asset.width,
        height: asset.height,
      };
    }

    if (!params.storageKey || !params.url) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Provide mediaId, or both storageKey and url',
      });
    }

    if (params.assertLegacyPrefix === 'products') {
      this.storage.assertProductStorageKey(params.storageKey);
    } else if (params.assertLegacyPrefix === 'collections') {
      this.storage.assertCollectionStorageKey(params.storageKey);
    }

    const existing = await this.prisma.mediaAsset.findUnique({
      where: { storageKey: params.storageKey },
    });
    if (existing) {
      return {
        mediaId: existing.id,
        storageKey: existing.storageKey,
        url: existing.url,
        alt: params.alt !== undefined ? params.alt : existing.alt,
        width: existing.width,
        height: existing.height,
      };
    }

    const filename = basename(params.storageKey) || `file-${randomUUID().slice(0, 8)}`;
    const contentType = this.guessContentType(filename);
    const { kind, extension } = this.deriveKindAndExtension(contentType, filename);
    const asset = await this.prisma.mediaAsset.create({
      data: {
        filename,
        url: params.url,
        storageKey: params.storageKey,
        contentType,
        kind,
        extension,
        sizeBytes: 0,
        alt: params.alt?.trim() || null,
      },
    });
    return {
      mediaId: asset.id,
      storageKey: asset.storageKey,
      url: asset.url,
      alt: params.alt !== undefined ? params.alt : asset.alt,
      width: asset.width,
      height: asset.height,
    };
  }

  private async assertExists(id: string) {
    const found = await this.prisma.mediaAsset.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!found) {
      throw new NotFoundException({
        code: 'MEDIA_NOT_FOUND',
        message: 'Media asset not found',
      });
    }
  }

  private refsInclude() {
    return {
      productImages: {
        select: {
          id: true,
          productId: true,
          product: { select: { id: true, name: true } },
        },
      },
      collections: {
        where: { deletedAt: null },
        select: { id: true, title: true },
      },
    } as const;
  }

  private mapAsset(asset: MediaWithRefs) {
    const references = this.buildReferences(asset);
    return {
      id: asset.id,
      filename: asset.filename,
      url: asset.url,
      storageKey: asset.storageKey,
      contentType: asset.contentType,
      kind: asset.kind,
      extension: asset.extension,
      sizeBytes: asset.sizeBytes,
      alt: asset.alt,
      width: asset.width,
      height: asset.height,
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
      referenceCount: references.length,
      references,
    };
  }

  private buildReferences(asset: MediaWithRefs): MediaReference[] {
    const productRefs = new Map<string, MediaReference>();
    for (const img of asset.productImages) {
      if (!productRefs.has(img.productId)) {
        productRefs.set(img.productId, {
          type: 'product',
          id: img.productId,
          label: img.product.name,
        });
      }
    }
    const collectionRefs = asset.collections.map((c) => ({
      type: 'collection' as const,
      id: c.id,
      label: c.title,
    }));
    return [...productRefs.values(), ...collectionRefs];
  }

  private resolveOrderBy(
    sort: MediaSort,
  ): Prisma.MediaAssetOrderByWithRelationInput | Prisma.MediaAssetOrderByWithRelationInput[] {
    switch (sort) {
      case MediaSort.OLDEST:
        return { createdAt: 'asc' };
      case MediaSort.NAME:
        return [{ filename: 'asc' }, { createdAt: 'desc' }];
      case MediaSort.SIZE:
        return [{ sizeBytes: 'desc' }, { createdAt: 'desc' }];
      case MediaSort.NEWEST:
      default:
        return { createdAt: 'desc' };
    }
  }

  deriveKindAndExtension(
    contentType: string,
    filename: string,
  ): { kind: MediaKind; extension: string } {
    const normalized = contentType.trim().toLowerCase();
    const fromName = extname(filename).replace(/^\./, '').toLowerCase();

    const extensionFromType: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/svg+xml': 'svg',
      'image/avif': 'avif',
      'video/mp4': 'mp4',
      'video/webm': 'webm',
      'video/quicktime': 'mov',
      'model/gltf-binary': 'glb',
      'model/gltf+json': 'gltf',
    };

    let kind: MediaKind;
    if (normalized.startsWith('image/')) kind = MediaKind.IMAGE;
    else if (normalized.startsWith('video/')) kind = MediaKind.VIDEO;
    else if (normalized.startsWith('model/') || ['glb', 'gltf'].includes(fromName))
      kind = MediaKind.MODEL;
    else if (normalized === 'application/octet-stream' && ['glb', 'gltf'].includes(fromName))
      kind = MediaKind.MODEL;
    else {
      throw new BadRequestException({
        code: 'UNSUPPORTED_CONTENT_TYPE',
        message: 'Unsupported content type',
      });
    }

    const extension = fromName || extensionFromType[normalized];
    if (!extension) {
      throw new BadRequestException({
        code: 'INVALID_EXTENSION',
        message: 'Could not determine file extension',
      });
    }

    return { kind, extension };
  }

  private guessContentType(filename: string): string {
    const ext = extname(filename).replace(/^\./, '').toLowerCase();
    const map: Record<string, string> = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
      gif: 'image/gif',
      svg: 'image/svg+xml',
      avif: 'image/avif',
      mp4: 'video/mp4',
      webm: 'video/webm',
      mov: 'video/quicktime',
      glb: 'model/gltf-binary',
      gltf: 'model/gltf+json',
    };
    return map[ext] ?? 'application/octet-stream';
  }

  private filenameFromUrl(url: string): string | null {
    try {
      const path = new URL(url).pathname;
      const name = basename(path);
      return name && name !== '/' ? decodeURIComponent(name) : null;
    } catch {
      return null;
    }
  }
}
