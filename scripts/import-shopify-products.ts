/**
 * Import products + inventory from a Shopify products CSV export.
 *
 * Usage:
 *   npm run import:shopify
 *   npm run import:shopify -- --csv public/products_export.csv --dry-run
 *   npm run import:shopify -- --skip-images
 *   npm run import:shopify -- --replace-images
 *
 * Idempotent by product slug (Handle) and variant SKU.
 * No schema changes required — maps onto Product / ProductVariant / ProductImage.
 */
import { createHash, randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { PrismaClient, ProductStatus, InventoryMovementType } from '@prisma/client';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

type CliOptions = {
  csvPath: string;
  dryRun: boolean;
  skipImages: boolean;
  replaceImages: boolean;
};

type ShopifyImage = {
  src: string;
  position: number;
  alt: string | null;
};

type ShopifyVariant = {
  sku: string;
  title: string;
  price: string;
  compareAtPrice: string | null;
  onHandQuantity: number;
  weightGrams: number | null;
};

type ShopifyProduct = {
  handle: string;
  title: string;
  description: string | null;
  vendor: string | null;
  status: ProductStatus;
  seoTitle: string | null;
  seoDescription: string | null;
  variants: ShopifyVariant[];
  images: ShopifyImage[];
};

function loadEnvFile() {
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    csvPath: resolve(process.cwd(), 'public/products_export.csv'),
    dryRun: false,
    skipImages: false,
    replaceImages: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--csv') {
      opts.csvPath = resolve(process.cwd(), argv[++i] ?? '');
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--skip-images') {
      opts.skipImages = true;
    } else if (arg === '--replace-images') {
      opts.replaceImages = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Import Shopify products CSV into the catalog.

Options:
  --csv <path>       Path to Shopify products export (default: public/products_export.csv)
  --dry-run          Parse and report without writing
  --skip-images      Do not download / upload images
  --replace-images   Delete existing product images before re-importing
`);
      process.exit(0);
    }
  }
  return opts;
}

function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function mapStatus(raw: string | undefined, published: string | undefined): ProductStatus {
  const status = (raw ?? '').trim().toLowerCase();
  if (status === 'active') return ProductStatus.ACTIVE;
  if (status === 'archived') return ProductStatus.ARCHIVED;
  if (status === 'draft') return ProductStatus.DRAFT;
  if ((published ?? '').trim().toLowerCase() === 'true') return ProductStatus.ACTIVE;
  return ProductStatus.DRAFT;
}

function parseMoney(raw: string | undefined): string | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return n.toFixed(2);
}

function parseIntOr(raw: string | undefined, fallback: number): number {
  const v = (raw ?? '').trim();
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

function variantTitleFromRow(row: Record<string, string>): string {
  const parts = [
    row['Option1 Value'],
    row['Option2 Value'],
    row['Option3 Value'],
  ]
    .map((p) => (p ?? '').trim())
    .filter(Boolean);
  if (!parts.length) return 'Default';
  if (parts.length === 1 && parts[0] === 'Default Title') return 'Default';
  return parts.join(' / ');
}

function groupShopifyRows(rows: Record<string, string>[]): ShopifyProduct[] {
  const byHandle = new Map<string, ShopifyProduct>();

  for (const row of rows) {
    const handle = (row.Handle ?? '').trim();
    if (!handle) continue;

    let product = byHandle.get(handle);
    if (!product) {
      product = {
        handle,
        title: '',
        description: null,
        vendor: null,
        status: ProductStatus.DRAFT,
        seoTitle: null,
        seoDescription: null,
        variants: [],
        images: [],
      };
      byHandle.set(handle, product);
    }

    const title = (row.Title ?? '').trim();
    if (title) {
      product.title = title;
      product.description = (row['Body (HTML)'] ?? '').trim() || null;
      product.vendor = (row.Vendor ?? '').trim() || null;
      product.status = mapStatus(row.Status, row.Published);
      product.seoTitle = (row['SEO Title'] ?? '').trim() || null;
      product.seoDescription = (row['SEO Description'] ?? '').trim() || null;
    }

    const price = parseMoney(row['Variant Price']);
    // Shopify variant rows always have a price; image-only continuation rows do not.
    if (price) {
      let sku = (row['Variant SKU'] ?? '').trim();
      if (!sku) {
        sku = `IMP-${slugify(handle)}`.slice(0, 64);
      }
      const existing = product.variants.find((v) => v.sku === sku);
      if (!existing) {
        product.variants.push({
          sku,
          title: variantTitleFromRow(row),
          price,
          compareAtPrice: parseMoney(row['Variant Compare At Price']),
          onHandQuantity: Math.max(0, parseIntOr(row['Variant Inventory Qty'], 0)),
          weightGrams: (() => {
            const g = parseIntOr(row['Variant Grams'], 0);
            return g > 0 ? g : null;
          })(),
        });
      }
    }

    const imageSrc = (row['Image Src'] ?? '').trim();
    if (imageSrc) {
      const position = Math.max(1, parseIntOr(row['Image Position'], product.images.length + 1));
      if (!product.images.some((img) => img.src === imageSrc)) {
        product.images.push({
          src: imageSrc,
          position,
          alt: (row['Image Alt Text'] ?? '').trim() || null,
        });
      }
    }

    const variantImage = (row['Variant Image'] ?? '').trim();
    if (variantImage && !product.images.some((img) => img.src === variantImage)) {
      product.images.push({
        src: variantImage,
        position: product.images.length + 1,
        alt: null,
      });
    }
  }

  const products = [...byHandle.values()].filter((p) => p.title && p.variants.length > 0);
  for (const p of products) {
    p.images.sort((a, b) => a.position - b.position);
  }
  // Shopify exports sometimes duplicate the same SKU under mojibake handles (™ → ª/陋).
  // Collapse those into one product, preferring the cleanest handle and merging images.
  return dedupeBySku(products);
}

function handleScore(handle: string): number {
  let score = 0;
  for (const ch of handle) {
    const code = ch.charCodeAt(0);
    if ((code >= 48 && code <= 57) || (code >= 97 && code <= 122) || ch === '-') score += 2;
    else if (code < 128) score += 1;
    else score -= 5;
  }
  return score;
}

function dedupeBySku(products: ShopifyProduct[]): ShopifyProduct[] {
  const bySku = new Map<string, ShopifyProduct>();
  const extras: ShopifyProduct[] = [];

  for (const product of products) {
    const primarySku = product.variants[0]?.sku;
    if (!primarySku) {
      extras.push(product);
      continue;
    }
    const existing = bySku.get(primarySku);
    if (!existing) {
      bySku.set(primarySku, product);
      continue;
    }
    const preferNew = handleScore(product.handle) > handleScore(existing.handle);
    const keep = preferNew ? product : existing;
    const drop = preferNew ? existing : product;
    if (preferNew) bySku.set(primarySku, keep);
    for (const img of drop.images) {
      if (!keep.images.some((i) => i.src === img.src)) {
        keep.images.push(img);
      }
    }
    keep.images.sort((a, b) => a.position - b.position);
    if (!keep.description && drop.description) keep.description = drop.description;
  }

  return [...bySku.values(), ...extras];
}

async function mapPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  async function run(): Promise<void> {
    for (; ;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      await worker(items[index] as T, index);
    }
  }
  const n = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: n }, () => run()));
}

/** Minimal RFC4180 CSV parser (handles quoted multiline fields from Shopify exports). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const input = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = input[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || (ch === '\r' && next === '\n')) {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      if (ch === '\r') i += 1;
    } else if (ch === '\r') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

function readShopifyCsv(csvPath: string): Record<string, string>[] {
  const grid = parseCsv(readFileSync(csvPath, 'utf8'));
  if (!grid.length) return [];
  const headers = grid[0] ?? [];
  return grid.slice(1).map((cells) => {
    const row: Record<string, string> = {};
    for (let i = 0; i < headers.length; i += 1) {
      row[headers[i] ?? `col_${i}`] = cells[i] ?? '';
    }
    return row;
  });
}

function contentTypeFromUrl(url: string, fallbackHeader?: string | null): {
  contentType: string;
  extension: string;
} {
  const header = (fallbackHeader ?? '').split(';')[0]?.trim().toLowerCase();
  if (header && header.startsWith('image/')) {
    const ext =
      header === 'image/jpeg'
        ? 'jpg'
        : header === 'image/png'
          ? 'png'
          : header === 'image/webp'
            ? 'webp'
            : header === 'image/gif'
              ? 'gif'
              : 'jpg';
    return { contentType: header, extension: ext };
  }
  const path = url.split('?')[0] ?? url;
  const match = path.match(/\.(jpe?g|png|webp|gif)$/i);
  const extension = (match?.[1] ?? 'jpg').toLowerCase().replace('jpeg', 'jpg');
  const contentType =
    extension === 'png'
      ? 'image/png'
      : extension === 'webp'
        ? 'image/webp'
        : extension === 'gif'
          ? 'image/gif'
          : 'image/jpeg';
  return { contentType, extension };
}

async function downloadImage(url: string): Promise<{
  body: Buffer;
  contentType: string;
  extension: string;
}> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const arrayBuffer = await res.arrayBuffer();
  const body = Buffer.from(arrayBuffer);
  const { contentType, extension } = contentTypeFromUrl(url, res.headers.get('content-type'));
  return { body, contentType, extension };
}

function createS3(): {
  client: S3Client;
  bucket: string;
  publicUrl: string;
} {
  const endpoint = process.env.S3_ENDPOINT;
  const region = process.env.S3_REGION ?? 'us-east-1';
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  const publicUrl = (process.env.S3_PUBLIC_URL ?? '').replace(/\/$/, '');
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey || !publicUrl) {
    throw new Error(
      'Missing S3 env (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_PUBLIC_URL)',
    );
  }
  return {
    client: new S3Client({
      region,
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    }),
    bucket,
    publicUrl,
  };
}

async function ensureCategory(
  prisma: PrismaClient,
  vendor: string | null,
  dryRun: boolean,
): Promise<string | null> {
  if (!vendor) return null;
  const slug = slugify(vendor) || 'imported';
  const name = vendor.trim();
  if (dryRun) return `dry-run-category:${slug}`;
  const category = await prisma.category.upsert({
    where: { slug },
    update: { name, deletedAt: null },
    create: {
      name,
      slug,
      description: `Imported from Shopify vendor "${name}"`,
      position: 0,
    },
  });
  return category.id;
}

async function main() {
  loadEnvFile();
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.csvPath)) {
    throw new Error(`CSV not found: ${opts.csvPath}`);
  }

  console.log(`Reading ${opts.csvPath}…`);
  const rows = readShopifyCsv(opts.csvPath);
  const products = groupShopifyRows(rows);
  console.log(`Parsed ${rows.length} CSV rows → ${products.length} products (after SKU dedupe)`);

  if (opts.dryRun) {
    for (const p of products.slice(0, 5)) {
      console.log(
        `  - ${p.handle}: ${p.title} | sku=${p.variants[0]?.sku} qty=${p.variants[0]?.onHandQuantity} images=${p.images.length} status=${p.status}`,
      );
    }
    if (products.length > 5) console.log(`  …and ${products.length - 5} more`);
    console.log('Dry run complete — no writes.');
    return;
  }

  const prisma = new PrismaClient();
  const s3 = opts.skipImages ? null : createS3();
  const stats = { created: 0, updated: 0, images: 0, errors: 0, imageErrors: 0 };
  const categoryCache = new Map<string, string | null>();
  const CONCURRENCY = 8;
  const startedAt = Date.now();

  // Pre-assign unique slugs so concurrent workers don't collide.
  const slugByHandle = new Map<string, string>();
  {
    const taken = new Set<string>();
    for (const product of products) {
      const base = slugify(product.handle) || slugify(product.title) || `product-${Date.now()}`;
      let candidate = base;
      let i = 2;
      while (taken.has(candidate)) {
        candidate = `${base}-${i}`;
        i += 1;
      }
      taken.add(candidate);
      slugByHandle.set(product.handle, candidate);
    }
  }

  // Pre-create categories so concurrent workers don't race on insert.
  const vendors = [...new Set(products.map((p) => p.vendor).filter(Boolean))] as string[];
  for (const vendor of vendors) {
    const id = await ensureCategory(prisma, vendor, false);
    categoryCache.set(vendor, id);
  }
  categoryCache.set('', null);

  async function resolveCategoryId(vendor: string | null): Promise<string | null> {
    const key = vendor ?? '';
    if (categoryCache.has(key)) return categoryCache.get(key) ?? null;
    const id = await ensureCategory(prisma, vendor, false);
    categoryCache.set(key, id);
    return id;
  }

  try {
    await mapPool(products, CONCURRENCY, async (product, index) => {
      try {
        const categoryId = await resolveCategoryId(product.vendor);
        const slug = slugByHandle.get(product.handle)!;
        const existing = await prisma.product.findUnique({
          where: { slug },
          include: { variants: true, images: true },
        });

        for (const variant of product.variants) {
          const skuOwner = await prisma.productVariant.findUnique({
            where: { sku: variant.sku },
            select: { productId: true, product: { select: { slug: true } } },
          });
          if (skuOwner && (!existing || skuOwner.productId !== existing.id)) {
            throw new Error(
              `SKU ${variant.sku} already belongs to product slug=${skuOwner.product.slug}`,
            );
          }
        }

        let productId: string;
        if (!existing) {
          const created = await prisma.product.create({
            data: {
              name: product.title,
              slug,
              description: product.description,
              status: product.status,
              categoryId,
              seoTitle: product.seoTitle,
              seoDescription: product.seoDescription,
              variants: {
                create: product.variants.map((v, variantIndex) => ({
                  sku: v.sku,
                  title: v.title,
                  price: v.price,
                  compareAtPrice: v.compareAtPrice ?? undefined,
                  onHandQuantity: v.onHandQuantity,
                  weightGrams: v.weightGrams ?? undefined,
                  isDefault: variantIndex === 0,
                  status: 'ACTIVE',
                })),
              },
            },
            include: { variants: true },
          });
          productId = created.id;
          for (const v of created.variants) {
            if (v.onHandQuantity > 0) {
              await prisma.inventoryMovement.create({
                data: {
                  variantId: v.id,
                  type: InventoryMovementType.RESTOCK,
                  quantityChange: v.onHandQuantity,
                  onHandAfter: v.onHandQuantity,
                  reservedAfter: 0,
                  reason: 'Shopify CSV import',
                },
              });
            }
          }
          stats.created += 1;
        } else {
          productId = existing.id;
          await prisma.product.update({
            where: { id: existing.id },
            data: {
              name: product.title,
              description: product.description,
              status: product.status,
              categoryId,
              seoTitle: product.seoTitle,
              seoDescription: product.seoDescription,
              deletedAt: null,
            },
          });

          for (const [variantIndex, variant] of product.variants.entries()) {
            const current = existing.variants.find((v) => v.sku === variant.sku);
            if (!current) {
              const created = await prisma.productVariant.create({
                data: {
                  productId: existing.id,
                  sku: variant.sku,
                  title: variant.title,
                  price: variant.price,
                  compareAtPrice: variant.compareAtPrice ?? undefined,
                  onHandQuantity: variant.onHandQuantity,
                  weightGrams: variant.weightGrams ?? undefined,
                  isDefault: variantIndex === 0 && !existing.variants.some((v) => v.isDefault),
                  status: 'ACTIVE',
                },
              });
              if (variant.onHandQuantity > 0) {
                await prisma.inventoryMovement.create({
                  data: {
                    variantId: created.id,
                    type: InventoryMovementType.RESTOCK,
                    quantityChange: variant.onHandQuantity,
                    onHandAfter: variant.onHandQuantity,
                    reservedAfter: 0,
                    reason: 'Shopify CSV import',
                  },
                });
              }
            } else {
              const qtyDelta = variant.onHandQuantity - current.onHandQuantity;
              await prisma.productVariant.update({
                where: { id: current.id },
                data: {
                  title: variant.title,
                  price: variant.price,
                  compareAtPrice: variant.compareAtPrice,
                  onHandQuantity: variant.onHandQuantity,
                  weightGrams: variant.weightGrams,
                  status: 'ACTIVE',
                },
              });
              if (qtyDelta !== 0) {
                await prisma.inventoryMovement.create({
                  data: {
                    variantId: current.id,
                    type:
                      qtyDelta > 0
                        ? InventoryMovementType.RESTOCK
                        : InventoryMovementType.ADJUSTMENT,
                    quantityChange: qtyDelta,
                    onHandAfter: variant.onHandQuantity,
                    reservedAfter: current.reservedQuantity,
                    reason: 'Shopify CSV import inventory sync',
                  },
                });
              }
            }
          }
          stats.updated += 1;
        }

        if (!opts.skipImages && s3) {
          if (opts.replaceImages) {
            await prisma.productImage.deleteMany({ where: { productId } });
          }

          const imagesAfterDelete = await prisma.productImage.findMany({
            where: { productId },
          });
          const knownKeys = new Set(imagesAfterDelete.map((img) => img.storageKey));

          for (const image of product.images) {
            const fingerprint = createHash('sha1').update(image.src).digest('hex').slice(0, 12);
            if ([...knownKeys].some((k) => k.includes(fingerprint))) continue;

            try {
              const downloaded = await downloadImage(image.src);
              const storageKey = `products/${randomUUID()}-${fingerprint}.${downloaded.extension}`;
              await s3.client.send(
                new PutObjectCommand({
                  Bucket: s3.bucket,
                  Key: storageKey,
                  Body: downloaded.body,
                  ContentType: downloaded.contentType,
                }),
              );
              const publicUrl = `${s3.publicUrl}/${storageKey}`;
              await prisma.productImage.create({
                data: {
                  productId,
                  storageKey,
                  url: publicUrl,
                  alt: image.alt ?? product.title,
                  position: image.position - 1,
                },
              });
              knownKeys.add(storageKey);
              stats.images += 1;
            } catch (err) {
              stats.imageErrors += 1;
              if (stats.imageErrors <= 20) {
                console.warn(
                  `  image failed for ${slug}: ${image.src} — ${(err as Error).message}`,
                );
              }
            }
          }
        }

        const done = stats.created + stats.updated + stats.errors;
        if (done % 50 === 0 || index === products.length - 1) {
          const elapsed = ((Date.now() - startedAt) / 1000).toFixed(0);
          console.log(
            `Progress ${done}/${products.length} (created=${stats.created} updated=${stats.updated} images=${stats.images} errors=${stats.errors}) ${elapsed}s`,
          );
        }
      } catch (err) {
        stats.errors += 1;
        console.error(`Failed ${product.handle}: ${(err as Error).message}`);
      }
    });
  } finally {
    await prisma.$disconnect();
  }

  console.log(
    `\nDone. created=${stats.created} updated=${stats.updated} images=${stats.images} imageErrors=${stats.imageErrors} errors=${stats.errors}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
