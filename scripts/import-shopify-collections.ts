/**
 * Import Shopify collections CSV into Collection / CollectionProduct / CollectionRule.
 *
 * Usage:
 *   npm run import:shopify:collections
 *   npm run import:shopify:collections -- --csv public/collections.csv --dry-run
 *   npm run import:shopify:collections -- --skip-images
 *
 * Manual collections: Product Handles → INCLUDE memberships (position order).
 * Smart collections: Conditions → CollectionRule rows (e.g. "Tag equals Promotion").
 */
import { createHash, randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import {
  CollectionMembershipKind,
  CollectionRuleColumn,
  CollectionRuleRelation,
  CollectionSortOrder,
  CollectionStatus,
  PrismaClient,
} from '@prisma/client';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

type CliOptions = {
  csvPath: string;
  dryRun: boolean;
  skipImages: boolean;
};

type ParsedCondition = {
  column: CollectionRuleColumn;
  relation: CollectionRuleRelation;
  condition: string;
};

type ParsedCollection = {
  title: string;
  handle: string;
  type: 'manual' | 'smart';
  disjunctive: boolean;
  sortOrder: CollectionSortOrder;
  imageUrl: string | null;
  productHandles: string[];
  conditions: ParsedCondition[];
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
    csvPath: resolve(process.cwd(), 'public/collections.csv'),
    dryRun: false,
    skipImages: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--csv') {
      opts.csvPath = resolve(process.cwd(), argv[++i] ?? '');
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--skip-images') {
      opts.skipImages = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Import Shopify collections CSV.

Options:
  --csv <path>   Path to collections CSV (default: public/collections.csv)
  --dry-run      Parse and report without writing
  --skip-images  Do not download collection images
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

/** Minimal RFC4180 CSV parser. */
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

function readCsvRecords(csvPath: string): Record<string, string>[] {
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

function mapSortOrder(raw: string): CollectionSortOrder {
  const v = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  switch (v) {
    case 'MANUAL':
      return CollectionSortOrder.MANUAL;
    case 'CREATED_DESC':
    case 'CREATED':
    case 'NEWEST':
      return CollectionSortOrder.NEWEST;
    case 'PRICE_ASC':
    case 'PRICE_ASCENDING':
      return CollectionSortOrder.PRICE_ASC;
    case 'PRICE_DESC':
    case 'PRICE_DESCENDING':
      return CollectionSortOrder.PRICE_DESC;
    case 'ALPHA_ASC':
    case 'ALPHA_DESC':
    case 'TITLE_ASC':
    case 'TITLE_DESC':
    case 'NAME':
      return CollectionSortOrder.NAME;
    // BEST_SELLING / MOST_RELEVANT have no equivalent — keep manual order from CSV.
    default:
      return CollectionSortOrder.MANUAL;
  }
}

function mapRelation(raw: string): CollectionRuleRelation | null {
  const v = raw.trim().toLowerCase();
  switch (v) {
    case 'equals':
      return CollectionRuleRelation.EQUALS;
    case 'not equals':
    case 'not_equals':
      return CollectionRuleRelation.NOT_EQUALS;
    case 'contains':
      return CollectionRuleRelation.CONTAINS;
    case 'does not contain':
    case 'not contains':
    case 'not_contains':
      return CollectionRuleRelation.NOT_CONTAINS;
    case 'starts with':
    case 'starts_with':
      return CollectionRuleRelation.STARTS_WITH;
    case 'ends with':
    case 'ends_with':
      return CollectionRuleRelation.ENDS_WITH;
    case 'greater than':
    case 'greater_than':
      return CollectionRuleRelation.GREATER_THAN;
    case 'less than':
    case 'less_than':
      return CollectionRuleRelation.LESS_THAN;
    default:
      return null;
  }
}

function mapColumn(raw: string): CollectionRuleColumn | null {
  const v = raw.trim().toLowerCase();
  switch (v) {
    case 'title':
      return CollectionRuleColumn.TITLE;
    case 'type':
    case 'category':
    case 'product category':
      return CollectionRuleColumn.CATEGORY;
    case 'status':
      return CollectionRuleColumn.STATUS;
    case 'tag':
      return CollectionRuleColumn.TAG;
    case 'price':
    case 'variant price':
      return CollectionRuleColumn.PRICE;
    case 'compare at price':
    case 'compare_at_price':
      return CollectionRuleColumn.COMPARE_AT_PRICE;
    case 'inventory stock':
    case 'inventory':
    case 'variant inventory':
      return CollectionRuleColumn.INVENTORY_STOCK;
    default:
      return null;
  }
}

/** Parse Shopify condition strings like "Tag equals Promotion" (semicolon-separated). */
function parseConditions(raw: string): ParsedCondition[] {
  const text = raw.trim();
  if (!text) return [];
  const parts = text.split(';').map((p) => p.trim()).filter(Boolean);
  const out: ParsedCondition[] = [];
  for (const part of parts) {
    const match = part.match(
      /^(.+?)\s+(equals|not equals|contains|does not contain|starts with|ends with|greater than|less than)\s+(.+)$/i,
    );
    if (!match) {
      console.warn(`  unrecognized condition: ${part}`);
      continue;
    }
    const column = mapColumn(match[1] ?? '');
    const relation = mapRelation(match[2] ?? '');
    const condition = (match[3] ?? '').trim();
    if (!column || !relation || !condition) {
      console.warn(`  unsupported condition: ${part}`);
      continue;
    }
    out.push({ column, relation, condition });
  }
  return out;
}

function parseCollections(rows: Record<string, string>[]): ParsedCollection[] {
  return rows
    .map((row) => {
      const title = (row.Title ?? '').trim();
      const handle = (row.Handle ?? '').trim();
      if (!title || !handle) return null;
      const typeRaw = (row['Collection Type'] ?? '').trim().toLowerCase();
      const type: 'manual' | 'smart' = typeRaw.includes('smart') ? 'smart' : 'manual';
      const matchRaw = (row['Conditions Match'] ?? '').trim().toLowerCase();
      const disjunctive = matchRaw.startsWith('any');
      const productHandles = (row['Product Handles'] ?? '')
        .split(';')
        .map((h) => h.trim())
        .filter(Boolean);
      return {
        title,
        handle,
        type,
        disjunctive,
        sortOrder: mapSortOrder(row['Sort Order'] ?? ''),
        imageUrl: (row['Image URL'] ?? '').trim() || null,
        productHandles,
        conditions: parseConditions(row.Conditions ?? ''),
      } satisfies ParsedCollection;
    })
    .filter((c): c is ParsedCollection => Boolean(c));
}

function createS3(): { client: S3Client; bucket: string; publicUrl: string } {
  const endpoint = process.env.S3_ENDPOINT;
  const region = process.env.S3_REGION ?? 'us-east-1';
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  const publicUrl = (process.env.S3_PUBLIC_URL ?? '').replace(/\/$/, '');
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey || !publicUrl) {
    throw new Error('Missing S3 env for collection image upload');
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

function contentTypeFromUrl(url: string, header?: string | null): {
  contentType: string;
  extension: string;
} {
  const fromHeader = (header ?? '').split(';')[0]?.trim().toLowerCase();
  if (fromHeader?.startsWith('image/')) {
    const extension =
      fromHeader === 'image/png'
        ? 'png'
        : fromHeader === 'image/webp'
          ? 'webp'
          : fromHeader === 'image/gif'
            ? 'gif'
            : 'jpg';
    return { contentType: fromHeader, extension };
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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const { contentType, extension } = contentTypeFromUrl(url, res.headers.get('content-type'));
  return { body, contentType, extension };
}

type ProductRef = { id: string; slug: string };

function buildProductIndex(products: ProductRef[]) {
  const bySlug = new Map<string, ProductRef>();
  for (const p of products) bySlug.set(p.slug, p);

  function resolve(handle: string): ProductRef | null {
    const ascii = handle.replace(/[^\x00-\x7F]/g, '');
    const candidates = [
      handle,
      slugify(handle),
      slugify(ascii),
      // Shopify sometimes stores a short handle while the product slug grew longer.
      ascii.toLowerCase().trim(),
    ].filter(Boolean);

    for (const c of candidates) {
      const hit = bySlug.get(c);
      if (hit) return hit;
    }

    // Prefix match: handle is a strict prefix of the product slug (common for shortened handles).
    const prefixKeys = [...new Set(candidates.map((c) => c.toLowerCase()))];
    const matches: ProductRef[] = [];
    for (const p of products) {
      for (const key of prefixKeys) {
        if (!key) continue;
        if (p.slug === key || p.slug.startsWith(`${key}-`)) {
          matches.push(p);
          break;
        }
      }
    }
    if (!matches.length) return null;
    matches.sort((a, b) => a.slug.length - b.slug.length || a.slug.localeCompare(b.slug));
    return matches[0] ?? null;
  }

  return { resolve };
}

async function main() {
  loadEnvFile();
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.csvPath)) {
    throw new Error(`CSV not found: ${opts.csvPath}`);
  }

  console.log(`Reading ${opts.csvPath}…`);
  const rows = readCsvRecords(opts.csvPath);
  const collections = parseCollections(rows);
  console.log(`Parsed ${collections.length} collections`);

  if (opts.dryRun) {
    for (const c of collections) {
      console.log(
        `  - ${c.handle}: ${c.title} | ${c.type} | products=${c.productHandles.length} rules=${c.conditions.length} sort=${c.sortOrder}`,
      );
    }
    console.log('Dry run complete — no writes.');
    return;
  }

  const prisma = new PrismaClient();
  const s3 = opts.skipImages ? null : createS3();
  const stats = {
    created: 0,
    updated: 0,
    memberships: 0,
    missingHandles: 0,
    rules: 0,
    images: 0,
    errors: 0,
  };
  const missingSamples: string[] = [];

  try {
    const products = await prisma.product.findMany({
      where: { deletedAt: null },
      select: { id: true, slug: true },
    });
    const index = buildProductIndex(products);
    console.log(`Loaded ${products.length} products for handle matching`);

    // Ensure tags referenced by smart rules exist (even if no products are tagged yet).
    for (const collection of collections) {
      for (const rule of collection.conditions) {
        if (rule.column !== CollectionRuleColumn.TAG) continue;
        const tagSlug = slugify(rule.condition) || 'tag';
        await prisma.tag.upsert({
          where: { slug: tagSlug },
          update: { name: rule.condition },
          create: { name: rule.condition, slug: tagSlug },
        });
      }
    }

    for (const collection of collections) {
      try {
        const slug = slugify(collection.handle) || slugify(collection.title);
        const existing = await prisma.collection.findUnique({ where: { slug } });

        let imageStorageKey: string | null = existing?.imageStorageKey ?? null;
        let imageUrl: string | null = existing?.imageUrl ?? null;
        let imageAlt: string | null = existing?.imageAlt ?? null;

        if (collection.imageUrl && s3) {
          try {
            const downloaded = await downloadImage(collection.imageUrl);
            const fingerprint = createHash('sha1')
              .update(collection.imageUrl)
              .digest('hex')
              .slice(0, 12);
            const storageKey = `collections/${randomUUID()}-${fingerprint}.${downloaded.extension}`;
            await s3.client.send(
              new PutObjectCommand({
                Bucket: s3.bucket,
                Key: storageKey,
                Body: downloaded.body,
                ContentType: downloaded.contentType,
              }),
            );
            imageStorageKey = storageKey;
            imageUrl = `${s3.publicUrl}/${storageKey}`;
            imageAlt = collection.title;
            stats.images += 1;
          } catch (err) {
            console.warn(
              `  image failed for ${slug}: ${collection.imageUrl} — ${(err as Error).message}`,
            );
          }
        }

        const data = {
          title: collection.title,
          description: null as string | null,
          status: CollectionStatus.ACTIVE,
          disjunctive: collection.disjunctive,
          sortOrder: collection.sortOrder,
          imageStorageKey,
          imageUrl,
          imageAlt,
          deletedAt: null,
        };

        let collectionId: string;
        if (!existing) {
          const created = await prisma.collection.create({
            data: { ...data, slug },
          });
          collectionId = created.id;
          stats.created += 1;
        } else {
          await prisma.collection.update({
            where: { id: existing.id },
            data,
          });
          collectionId = existing.id;
          stats.updated += 1;
        }

        // Replace rules
        await prisma.collectionRule.deleteMany({ where: { collectionId } });
        if (collection.conditions.length) {
          await prisma.collectionRule.createMany({
            data: collection.conditions.map((rule, position) => ({
              collectionId,
              column: rule.column,
              relation: rule.relation,
              condition: rule.condition,
              position,
            })),
          });
          stats.rules += collection.conditions.length;
        }

        // Replace memberships for manual collections (and any CSV that lists handles)
        await prisma.collectionProduct.deleteMany({ where: { collectionId } });
        const memberships: {
          collectionId: string;
          productId: string;
          kind: CollectionMembershipKind;
          position: number;
        }[] = [];
        const seenProductIds = new Set<string>();
        let position = 0;
        for (const handle of collection.productHandles) {
          const product = index.resolve(handle);
          if (!product) {
            stats.missingHandles += 1;
            if (missingSamples.length < 25) missingSamples.push(`${slug}: ${handle}`);
            continue;
          }
          if (seenProductIds.has(product.id)) continue;
          seenProductIds.add(product.id);
          memberships.push({
            collectionId,
            productId: product.id,
            kind: CollectionMembershipKind.INCLUDE,
            position,
          });
          position += 1;
        }
        if (memberships.length) {
          // createMany in chunks to avoid huge payloads
          const chunkSize = 200;
          for (let i = 0; i < memberships.length; i += chunkSize) {
            await prisma.collectionProduct.createMany({
              data: memberships.slice(i, i + chunkSize),
            });
          }
          stats.memberships += memberships.length;
        }

        console.log(
          `${existing ? 'Updated' : 'Created'} ${slug} (${collection.type}) members=${memberships.length}/${collection.productHandles.length} rules=${collection.conditions.length}`,
        );
      } catch (err) {
        stats.errors += 1;
        console.error(`Failed ${collection.handle}: ${(err as Error).message}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  if (missingSamples.length) {
    console.log('\nSample missing product handles:');
    for (const sample of missingSamples) console.log(`  - ${sample}`);
  }

  console.log(
    `\nDone. created=${stats.created} updated=${stats.updated} memberships=${stats.memberships} missingHandles=${stats.missingHandles} rules=${stats.rules} images=${stats.images} errors=${stats.errors}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
