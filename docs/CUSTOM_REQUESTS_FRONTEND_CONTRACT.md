# Custom Requests Frontend Contract

> **How to use this file:** Copy everything below the line into a new Cursor/Codex agent session as the implementation brief for **custom requests only**. Do not invent endpoints, pricing, or auth gates. The backend already exists; integrate against it.

---

You are a senior frontend engineer. Implement **storefront + admin UI** for the Custom Requests feature against the NestJS API in this repository.

This feature is **intake / quote request**, not checkout. There is no price, cart line, or convert-to-order flow in v1.

Base API: `{API_ORIGIN}/api/v1` (default `http://localhost:3000/api/v1`).  
Responses use the standard envelope: read business data from `response.data` (and `meta` when present). Errors expose `code` + `message`.

## 1. Locked decisions

| Decision | Locked choice |
|---|---|
| Auth on submit | **Public** (no login required) |
| Contact | `name` required; **at least one of** `email` or `phone` |
| Product link | Optional `productId` (ACTIVE product) or omit for standalone |
| Content | `description` and images each optional, but need **description and/or ≥1 image** |
| Images | Max **5**; image types only; storage keys under `custom-requests/` |
| Pricing | None. Do not show totals, pay buttons, or quote amounts |
| Tracking | Public `GET` by id only (thank-you page). No public list |
| Admin | Status workflow + internal `adminNote`. No auto-order |

## 2. Routes to build

### Storefront

| Route | Purpose |
|---|---|
| `/custom-request` | Standalone form (no product) |
| `/products/[slug]` (CTA / panel) | Product-linked form; prefill `productId` from PDP |
| `/custom-request/[id]` | Thank-you / lookup by request id |

### Admin (`role === 'ADMIN'`)

| Route | Purpose |
|---|---|
| `/admin/custom-requests` | Inbox: filter by status / search / product |
| `/admin/custom-requests/[id]` | Detail: images, contact, product, status, admin note |

## 3. Public API

All paths below are under `/api/v1`. All are `@Public` (no Bearer required).

### 3.1 Presign image upload

`POST /custom-requests/uploads`  
Throttle: ~5 / 60s  

**Body:**

```ts
{ contentType: string; extension: string } // e.g. image/jpeg + jpg
```

**Allowed content types:** `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/svg+xml`, `image/avif`  
Extension must match content type.

**`data`:**

```ts
{
  uploadUrl: string;   // PUT binary here (S3/MinIO), not to the API
  storageKey: string;  // must start with custom-requests/
  publicUrl: string;
  maxBytes: number;
}
```

Client must:

1. Call presign
2. `PUT` file bytes to `uploadUrl` with matching `Content-Type`
3. Respect `maxBytes` before upload
4. Pass `storageKey` + `publicUrl` (as `url`) into create

### 3.2 Create request

`POST /custom-requests`  
Throttle: ~5 / 60s  
HTTP **201**

**Body:**

```ts
{
  name: string;              // 1–200
  email?: string;            // valid email if present
  phone?: string;            // 5–40 chars if present
  description?: string;      // ≤5000
  productId?: string;        // omit = standalone
  quantity?: number;         // ≥1; required when productId is set
  images?: Array<{
    storageKey: string;
    url: string;
    position?: number;       // default 0..n
  }>;                        // max 5
}
```

**Client validation (mirror server):**

- `name` non-empty
- `email` or `phone` (or both)
- `description?.trim()` or `images.length >= 1`
- If product-linked: send the product’s `id` from catalog/PDP (not slug)
- If product-linked: `quantity` integer ≥ 1

**Optional Bearer:** if the shopper is logged in, send `Authorization: Bearer <accessToken>`. Invalid/missing tokens are ignored; submit still succeeds. Valid access token may attach `userId` server-side.

**`data` (public shape):**

```ts
{
  id: string;
  productId: string | null;
  product: { id: string; name: string; slug: string; status: string } | null;
  name: string;
  email: string | null;
  phone: string | null;
  description: string | null;
  quantity: number | null;
  status: CustomRequestStatus; // usually NEW
  images: Array<{
    id: string;
    storageKey: string;
    url: string;
    position: number;
  }>;
  createdAt: string;
  updatedAt: string;
}
```

Never expect `adminNote` or `replies` on public responses.

After success: navigate to `/custom-request/[id]` (or show confirmation with the id).

### 3.3 Get by id (thank-you)

`GET /custom-requests/:id`  
Throttle: ~30 / 60s  

Same public `data` shape as create. **404** `CUSTOM_REQUEST_NOT_FOUND` if unknown.

There is **no** `GET /custom-requests` list for guests.

### 3.4 Media redirect (optional)

`GET /media/custom-requests/:file` → **302** to the object URL (or signed GET when private reads are on). Prefer the `url` returned at create/presign for display.

## 4. Error codes (map in UI)

| Code | When | UX |
|---|---|---|
| `CUSTOM_REQUEST_CONTACT_REQUIRED` | Neither email nor phone | Inline on contact fields |
| `CUSTOM_REQUEST_EMPTY` | No description and no images | Prompt for notes or photo |
| `CUSTOM_REQUEST_EMAIL_REQUIRED` | Admin reply but request has no email | Disable reply / ask for phone follow-up |
| `PRODUCT_NOT_FOUND` | Bad / inactive `productId` | Refresh PDP; clear link |
| `CUSTOM_REQUEST_NOT_FOUND` | Unknown id | Friendly not-found page |
| `INVALID_STORAGE_KEY` | Key not under `custom-requests/` | Re-presign; do not reuse product keys |
| `UNSUPPORTED_CONTENT_TYPE` / `CONTENT_TYPE_EXTENSION_MISMATCH` / `INVALID_EXTENSION` | Bad upload meta | Show allowed image types |
| `FILE_TOO_LARGE` | Over `maxBytes` | Show size limit |
| `VALIDATION_ERROR` | DTO whitelist / field rules | Field-level messages |
| `429` | Throttle | Back off; “try again shortly” |

## 5. Status machine (admin UI)

```ts
type CustomRequestStatus =
  | 'NEW'
  | 'IN_REVIEW'
  | 'CONTACTED'
  | 'CLOSED'
  | 'SPAM';
```

**Allowed transitions** (disable illegal options in the UI):

| From | To |
|---|---|
| `NEW` | `IN_REVIEW`, `CONTACTED`, `CLOSED`, `SPAM` |
| `IN_REVIEW` | `CONTACTED`, `CLOSED`, `SPAM` |
| `CONTACTED` | `CLOSED`, `SPAM`, `IN_REVIEW` |
| `CLOSED` | `IN_REVIEW` |
| `SPAM` | `IN_REVIEW`, `CLOSED` |

Illegal transition → `400` `INVALID_STATUS_TRANSITION`.

Suggested labels: New, In review, Contacted, Closed, Spam.

## 6. Admin API

All under `/api/v1/admin`, **Bearer + `role === 'ADMIN'`**.

### 6.1 List

`GET /admin/custom-requests`

**Query:**

```ts
{
  page?: number;      // default 1
  pageSize?: number;  // 1–100, default 20
  status?: CustomRequestStatus;
  q?: string;         // name, email, phone, description
  productId?: string;
}
```

**`data`:**

```ts
{
  items: AdminCustomRequest[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
```

### 6.2 Detail

`GET /admin/custom-requests/:id`

**Admin shape** = public shape plus:

```ts
{
  userId: string | null;
  user: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  } | null;
  adminNote: string | null;
  replies: Array<{
    id: string;
    body: string;
    createdAt: string;
    sentByUserId: string | null;
    sentBy: {
      id: string;
      email: string;
      firstName: string | null;
      lastName: string | null;
    } | null;
  }>; // newest first
}
```

### 6.3 Update

`PATCH /admin/custom-requests/:id`

**Body:**

```ts
{
  status?: CustomRequestStatus;
  adminNote?: string | null; // null clears
}
```

Returns updated admin shape. Status changes are audit-logged server-side.

### 6.4 Reply (email requester)

`POST /admin/custom-requests/:id/reply`  
Permission: `custom_requests.write`

**Body:**

```ts
{ body: string } // 1–5000
```

**Behavior:**

1. Requires request `email` (else `CUSTOM_REQUEST_EMAIL_REQUIRED`)
2. Persists a reply row
3. Emails the requester (`custom-request-reply` template)
4. If status is `NEW` or `IN_REVIEW`, sets status to `CONTACTED`
5. Returns updated admin shape (includes `replies`)

Audit action: `custom_request.reply`.

## 7. UX requirements

### Storefront form

1. Fields: name, email, phone, description/message (textarea), optional product select + quantity, image picker (0–5).
2. Product-linked: show product name/slug context; send `productId` + `quantity`. Do not require selecting a variant.
3. Standalone: omit `productId` (quantity optional/omitted).
4. Client-side enforce contact + non-empty content before submit; require quantity when a product is selected.
5. Upload images **before** create (presign → PUT → collect keys).
6. Disable submit while uploads/create in flight; handle `429`.
7. Success: thank-you with request id + optional status (usually `NEW`).
8. Copy should say the vendor will contact them; **no payment wording**.

### Admin inbox

1. Table: createdAt, name, contact, status, product (or “Standalone”), quantity, image count.
2. Filters: status chips/select, search `q`, optional product filter.
3. Detail: gallery, description, contact, linked product link to admin product, quantity, status select (only legal targets), admin note editor, reply composer + reply history.
4. Save status/note via PATCH; send reply via POST reply; toast on success/error.

## 8. Out of scope (do not build)

- Pricing, deposits, Stripe/Paystack on this flow
- Convert request → cart/order
- Guest list of “my requests” (beyond GET by id)
- SMS
- Editing/deleting a request as a guest after submit

## 9. Acceptance criteria

1. Guest can submit standalone request with name + email (or phone) + description, land on thank-you by id.
2. Guest can submit product-linked request from PDP/sheet with quantity and optional images (presign flow).
3. Empty body (no description, no images) is blocked client- and server-side.
4. Missing both email and phone is blocked.
5. Product-linked without quantity is blocked.
6. Admin can list, open, change status along allowed edges, set/clear `adminNote`, and email a reply.
7. Public responses never show `adminNote` or `replies`.
8. No invented endpoints; all calls use `/api/v1/custom-requests` and `/api/v1/admin/custom-requests`.

## 10. Related docs

- Full store API: [`docs/FRONTEND_CONTRACT.md`](./FRONTEND_CONTRACT.md)
- Backend brief: [`docs/MASTER_PROMPT.md`](./MASTER_PROMPT.md)

---

**End of custom requests frontend contract.** Implement only this feature against the live API.
