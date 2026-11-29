/**
 * Import Shopify blog articles CSV into BlogPost.
 *
 * Usage:
 *   npm run import:shopify:blog
 *   npm run import:shopify:blog -- --csv public/blog-posts.csv --dry-run
 */
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { BlogPostStatus, PrismaClient } from '@prisma/client';

type CliOptions = {
  csvPath: string;
  dryRun: boolean;
};

type ParsedArticle = {
  shopifyArticleId: string | null;
  title: string;
  slug: string;
  bodyHtml: string;
  excerpt: string | null;
  author: string | null;
  tags: string[];
  status: BlogPostStatus;
  publishedAt: Date | null;
  featuredImageUrl: string | null;
  featuredImageAlt: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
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
    csvPath: resolve(process.cwd(), 'public/blog-posts.csv'),
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--csv') {
      opts.csvPath = resolve(process.cwd(), argv[++i] ?? '');
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Import Shopify blog articles CSV.

Options:
  --csv <path>   Path to blog posts CSV (default: public/blog-posts.csv)
  --dry-run      Parse and report without writing
`);
      process.exit(0);
    }
  }
  return opts;
}

function slugify(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmed) && trimmed.length <= 220) {
    return trimmed;
  }
  return trimmed
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 220);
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

function parseBool(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

function parseDate(raw: string): Date | null {
  const v = raw.trim();
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function excerptFromHtml(html: string, maxLen = 280): string {
  const text = html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function parseTags(raw: string): string[] {
  if (!raw.trim()) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(',')) {
    const tag = part.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag.slice(0, 60));
  }
  return tags;
}

function normalizeShopifyId(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  const match = v.match(/Article\/(\d+)/i);
  return match?.[1] ? `gid://shopify/Article/${match[1]}` : v;
}

function mapRow(row: Record<string, string>): ParsedArticle | null {
  const title = (row.title ?? '').trim();
  if (!title) return null;

  const handle = (row.handle ?? '').trim();
  const slug = slugify(handle || title) || `post-${Date.now()}`;
  const bodyHtml = (row.body_html ?? '').trim();
  const excerptHtml = (row.excerpt_html ?? '').trim();
  const published = parseBool(row.published ?? '');
  const publishedAt = parseDate(row.published_at ?? '') ?? (published ? new Date() : null);

  return {
    shopifyArticleId: normalizeShopifyId(row.id ?? ''),
    title,
    slug,
    bodyHtml: bodyHtml || '<p></p>',
    excerpt: excerptHtml
      ? excerptFromHtml(excerptHtml)
      : bodyHtml
        ? excerptFromHtml(bodyHtml)
        : null,
    author: (row.author ?? '').trim() || null,
    tags: parseTags(row.tags ?? ''),
    status: published ? BlogPostStatus.PUBLISHED : BlogPostStatus.DRAFT,
    publishedAt: published ? publishedAt : publishedAt,
    featuredImageUrl: (row.featured_image_url ?? '').trim() || null,
    featuredImageAlt: (row.featured_image_alt ?? '').trim() || null,
    createdAt: parseDate(row.created_at ?? ''),
    updatedAt: parseDate(row.updated_at ?? ''),
  };
}

async function ensureUniqueSlug(
  prisma: PrismaClient,
  base: string,
  excludeId?: string,
): Promise<string> {
  let candidate = base;
  let i = 2;
  for (;;) {
    const existing = await prisma.blogPost.findFirst({
      where: {
        slug: candidate,
        ...(excludeId ? { NOT: { id: excludeId } } : {}),
      },
      select: { id: true },
    });
    if (!existing) return candidate;
    candidate = `${base}-${i}`;
    i += 1;
  }
}

async function main() {
  loadEnvFile();
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.csvPath)) {
    console.error(`CSV not found: ${opts.csvPath}`);
    process.exit(1);
  }

  const records = readCsvRecords(opts.csvPath);
  const articles = records.map(mapRow).filter((a): a is ParsedArticle => Boolean(a));
  console.log(`Parsed ${articles.length} articles from ${opts.csvPath}`);

  if (opts.dryRun) {
    for (const a of articles.slice(0, 5)) {
      console.log(`- ${a.slug} [${a.status}] author=${a.author ?? '-'} body=${a.bodyHtml.length}c`);
    }
    if (articles.length > 5) console.log(`… and ${articles.length - 5} more`);
    return;
  }

  const prisma = new PrismaClient();
  let created = 0;
  let updated = 0;

  try {
    for (const article of articles) {
      const existing = article.shopifyArticleId
        ? await prisma.blogPost.findUnique({
            where: { shopifyArticleId: article.shopifyArticleId },
            select: { id: true, slug: true },
          })
        : await prisma.blogPost.findFirst({
            where: { slug: article.slug },
            select: { id: true, slug: true },
          });

      const slug = await ensureUniqueSlug(prisma, article.slug, existing?.id);
      const data = {
        title: article.title,
        slug,
        bodyHtml: article.bodyHtml,
        excerpt: article.excerpt,
        author: article.author,
        tags: article.tags,
        status: article.status,
        publishedAt: article.publishedAt,
        featuredImageUrl: article.featuredImageUrl,
        featuredImageAlt: article.featuredImageAlt,
        shopifyArticleId: article.shopifyArticleId,
        deletedAt: null,
        ...(article.createdAt ? { createdAt: article.createdAt } : {}),
        ...(article.updatedAt ? { updatedAt: article.updatedAt } : {}),
      };

      if (existing) {
        await prisma.blogPost.update({
          where: { id: existing.id },
          data,
        });
        updated += 1;
        console.log(`updated ${slug}`);
      } else {
        await prisma.blogPost.create({ data });
        created += 1;
        console.log(`created ${slug}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  console.log(`Done. created=${created} updated=${updated}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
