# Blog Frontend Contract

> Copy into a Cursor/Codex session on `/storefront` to build public blog pages + admin CRUD.

---

Base API: `{API_ORIGIN}/api/v1`  
Envelope: business payload is in `response.data`.  
Auth: public routes need no token; admin routes need `Authorization: Bearer <accessToken>` and `role === 'ADMIN'` + active team membership.

## 1. Types

```ts
type BlogPostStatus = 'DRAFT' | 'PUBLISHED';

type BlogPostListItem = {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  author: string | null;
  tags: string[];
  publishedAt: string | null; // ISO
  featuredImageUrl: string | null;
  featuredImageAlt: string | null;
  createdAt: string; // ISO
};

type BlogPost = BlogPostListItem & {
  bodyHtml: string;
  status: BlogPostStatus;
  seoTitle: string | null;
  seoDescription: string | null;
  shopifyArticleId: string | null;
  updatedAt: string; // ISO
};
```

## 2. Public routes

| Method | Path          | Notes                                                           |
| ------ | ------------- | --------------------------------------------------------------- |
| GET    | `/blog`       | Published posts only (`publishedAt <= now`). Cursor pagination. |
| GET    | `/blog/:slug` | Published detail by slug. **404** `BLOG_POST_NOT_FOUND`.        |

### List query

| Param    | Type   | Default | Notes                                 |
| -------- | ------ | ------- | ------------------------------------- |
| `cursor` | string | —       | From previous `nextCursor`            |
| `limit`  | number | `20`    | 1–100                                 |
| `tag`    | string | —       | Exact tag match (tags are lowercased) |

### List response `data`

```ts
{
  items: BlogPostListItem[];
  nextCursor: string | null;
}
```

Detail response `data` is a full `BlogPost` (includes `bodyHtml`, `status`, SEO fields).

**Frontend notes**

- Render `bodyHtml` as trusted admin HTML (sanitize if your stack requires it).
- Use `seoTitle` / `seoDescription` when present; fall back to `title` / `excerpt`.
- List cards: title, excerpt, author, `publishedAt`, optional featured image.

## 3. Admin routes

Permission codes: `blog.read` / `blog.write`.

| Method | Path                    | Permission   | Notes                                           |
| ------ | ----------------------- | ------------ | ----------------------------------------------- |
| GET    | `/admin/blog-posts`     | `blog.read`  | Offset list (`page`, `pageSize`, `q`, `status`) |
| GET    | `/admin/blog-posts/:id` | `blog.read`  | Full post                                       |
| POST   | `/admin/blog-posts`     | `blog.write` | Create (**201** via envelope)                   |
| PATCH  | `/admin/blog-posts/:id` | `blog.write` | Partial update                                  |
| DELETE | `/admin/blog-posts/:id` | `blog.write` | Soft-delete (**204**)                           |

### Admin list query

| Param      | Type                   | Default | Notes                      |
| ---------- | ---------------------- | ------- | -------------------------- |
| `page`     | number                 | `1`     |                            |
| `pageSize` | number                 | `20`    | 1–100                      |
| `q`        | string                 | —       | Search title, slug, author |
| `status`   | `DRAFT` \| `PUBLISHED` | —       |                            |

### Admin list response `data`

```ts
{
  items: BlogPost[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
```

### Create / update body

```ts
type UpsertBlogPostBody = {
  title: string; // required on create
  slug?: string; // auto from title if omitted
  bodyHtml: string; // required on create
  excerpt?: string | null;
  author?: string | null;
  tags?: string[]; // normalized to lowercase unique
  status?: BlogPostStatus; // default DRAFT
  publishedAt?: string | null; // ISO; auto-set on first publish if omitted
  featuredImageUrl?: string | null; // http(s) URL
  featuredImageAlt?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
};
```

**Behavior**

- Publishing (`status: PUBLISHED`) without `publishedAt` sets `publishedAt` to now.
- Soft-delete sets `deletedAt` and forces `DRAFT`; post disappears from public + admin lists.
- Slug conflicts → **409** `BLOG_POST_SLUG_TAKEN`.
- Missing id → **404** `BLOG_POST_NOT_FOUND`.

## 4. Suggested UI

### Public

| Route          | Purpose                  |
| -------------- | ------------------------ |
| `/blog`        | Index of published posts |
| `/blog/[slug]` | Article page             |

### Admin

| Route              | Purpose                 | Permission                 |
| ------------------ | ----------------------- | -------------------------- |
| `/admin/blog`      | List + filters          | `blog.read`                |
| `/admin/blog/new`  | Create                  | `blog.write`               |
| `/admin/blog/[id]` | Edit / delete / publish | `blog.read` / `blog.write` |

Gate nav and mutations by `blog.read` / `blog.write` (editors get both; viewers get read only).

## 5. Import (ops)

Shopify CSV import (server):

```bash
npm run import:shopify:blog
npm run import:shopify:blog -- --csv public/blog-posts.csv --dry-run
```

Idempotent on `shopifyArticleId` (or slug fallback). Re-run updates existing rows.
