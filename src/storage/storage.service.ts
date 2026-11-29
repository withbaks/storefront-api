import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'crypto';
import { Env } from '../config/env.validation';

const IMAGE_CONTENT_TYPE_EXTENSIONS: Record<string, ReadonlySet<string>> = {
  'image/jpeg': new Set(['jpg', 'jpeg']),
  'image/png': new Set(['png']),
  'image/webp': new Set(['webp']),
  'image/gif': new Set(['gif']),
  'image/svg+xml': new Set(['svg']),
  'image/avif': new Set(['avif']),
};

const VIDEO_CONTENT_TYPE_EXTENSIONS: Record<string, ReadonlySet<string>> = {
  'video/mp4': new Set(['mp4']),
  'video/webm': new Set(['webm']),
  'video/quicktime': new Set(['mov']),
};

const MODEL_CONTENT_TYPE_EXTENSIONS: Record<string, ReadonlySet<string>> = {
  'model/gltf-binary': new Set(['glb']),
  'model/gltf+json': new Set(['gltf']),
  'application/octet-stream': new Set(['glb', 'gltf']),
};

const MEDIA_CONTENT_TYPE_EXTENSIONS: Record<string, ReadonlySet<string>> = {
  ...IMAGE_CONTENT_TYPE_EXTENSIONS,
  ...VIDEO_CONTENT_TYPE_EXTENSIONS,
  ...MODEL_CONTENT_TYPE_EXTENSIONS,
};

type StoragePrefix = 'products' | 'collections' | 'media' | 'custom-requests';

@Injectable()
export class StorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicUrl: string;
  private readonly maxUploadBytes: number;
  private readonly privateReads: boolean;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.bucket = config.get('S3_BUCKET', { infer: true });
    this.publicUrl = config.get('S3_PUBLIC_URL', { infer: true }).replace(/\/$/, '');
    this.maxUploadBytes = config.get('S3_UPLOAD_MAX_BYTES', { infer: true });
    this.privateReads = config.get('S3_PRIVATE_READS', { infer: true });
    this.client = new S3Client({
      region: config.get('S3_REGION', { infer: true }),
      endpoint: config.get('S3_ENDPOINT', { infer: true }),
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.get('S3_ACCESS_KEY_ID', { infer: true }),
        secretAccessKey: config.get('S3_SECRET_ACCESS_KEY', { infer: true }),
      },
    });
  }

  getMaxUploadBytes(): number {
    return this.maxUploadBytes;
  }

  assertProductStorageKey(storageKey: string): void {
    this.assertStorageKey(storageKey, 'products');
  }

  assertCollectionStorageKey(storageKey: string): void {
    this.assertStorageKey(storageKey, 'collections');
  }

  assertMediaStorageKey(storageKey: string): void {
    this.assertStorageKey(storageKey, 'media');
  }

  assertCustomRequestStorageKey(storageKey: string): void {
    this.assertStorageKey(storageKey, 'custom-requests');
  }

  async createProductImageUpload(params: {
    contentType: string;
    extension: string;
  }): Promise<{ uploadUrl: string; storageKey: string; publicUrl: string; maxBytes: number }> {
    return this.createUpload('products', params, IMAGE_CONTENT_TYPE_EXTENSIONS);
  }

  async createCollectionImageUpload(params: {
    contentType: string;
    extension: string;
  }): Promise<{ uploadUrl: string; storageKey: string; publicUrl: string; maxBytes: number }> {
    return this.createUpload('collections', params, IMAGE_CONTENT_TYPE_EXTENSIONS);
  }

  async createMediaUpload(params: {
    contentType: string;
    extension: string;
  }): Promise<{ uploadUrl: string; storageKey: string; publicUrl: string; maxBytes: number }> {
    return this.createUpload('media', params, MEDIA_CONTENT_TYPE_EXTENSIONS);
  }

  async createCustomRequestImageUpload(params: {
    contentType: string;
    extension: string;
  }): Promise<{ uploadUrl: string; storageKey: string; publicUrl: string; maxBytes: number }> {
    return this.createUpload('custom-requests', params, IMAGE_CONTENT_TYPE_EXTENSIONS);
  }

  async putObject(params: {
    storageKey: string;
    body: Buffer;
    contentType: string;
  }): Promise<void> {
    this.assertKnownStorageKey(params.storageKey);
    if (params.body.byteLength > this.maxUploadBytes) {
      throw new BadRequestException({
        code: 'FILE_TOO_LARGE',
        message: `File exceeds maximum size of ${this.maxUploadBytes} bytes`,
      });
    }
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: params.storageKey,
        Body: params.body,
        ContentType: params.contentType,
      }),
    );
  }

  /** Public object URL, or short-lived signed GET when S3_PRIVATE_READS is enabled. */
  async resolveReadUrl(storageKey: string, expiresInSeconds = 3600): Promise<string> {
    this.assertKnownStorageKey(storageKey);
    if (!this.privateReads) {
      return `${this.publicUrl}/${storageKey}`;
    }
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: storageKey,
    });
    return getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
  }

  usesPrivateReads(): boolean {
    return this.privateReads;
  }

  async deleteObject(storageKey: string): Promise<void> {
    this.assertKnownStorageKey(storageKey);
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: storageKey,
      }),
    );
  }

  private assertStorageKey(storageKey: string, prefix: StoragePrefix): void {
    if (!storageKey.startsWith(`${prefix}/`) || storageKey.includes('..')) {
      throw new BadRequestException({
        code: 'INVALID_STORAGE_KEY',
        message: `storageKey must be under ${prefix}/ prefix`,
      });
    }
  }

  private assertKnownStorageKey(storageKey: string): void {
    if (
      (!storageKey.startsWith('products/') &&
        !storageKey.startsWith('collections/') &&
        !storageKey.startsWith('media/') &&
        !storageKey.startsWith('custom-requests/')) ||
      storageKey.includes('..')
    ) {
      throw new BadRequestException({
        code: 'INVALID_STORAGE_KEY',
        message:
          'storageKey must be under products/, collections/, media/, or custom-requests/ prefix',
      });
    }
  }

  private async createUpload(
    prefix: StoragePrefix,
    params: { contentType: string; extension: string },
    allowedMap: Record<string, ReadonlySet<string>>,
  ): Promise<{ uploadUrl: string; storageKey: string; publicUrl: string; maxBytes: number }> {
    const contentType = params.contentType.trim().toLowerCase();
    const allowed = allowedMap[contentType];
    if (!allowed) {
      throw new BadRequestException({
        code: 'UNSUPPORTED_CONTENT_TYPE',
        message: 'Unsupported content type',
      });
    }

    const extension = params.extension.replace(/^\./, '').trim().toLowerCase();
    if (!extension || extension.length > 16) {
      throw new BadRequestException({
        code: 'INVALID_EXTENSION',
        message: 'File extension is invalid or too long',
      });
    }
    if (!allowed.has(extension)) {
      throw new BadRequestException({
        code: 'CONTENT_TYPE_EXTENSION_MISMATCH',
        message: `Extension "${extension}" does not match content type "${contentType}"`,
      });
    }

    const storageKey = `${prefix}/${randomUUID()}.${extension}`;
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: storageKey,
      ContentType: contentType,
    });
    const uploadUrl = await getSignedUrl(this.client, command, { expiresIn: 900 });
    return {
      uploadUrl,
      storageKey,
      publicUrl: await this.resolveReadUrl(storageKey),
      maxBytes: this.maxUploadBytes,
    };
  }
}
