# Frontend Implementation Contract

> **How to use this file:** Copy everything below the line into a new Cursor/Codex agent session as the frontend implementation brief. Treat every locked decision and API rule as non-negotiable. Do not invent endpoints, guest checkout, or alternate auth models. The backend already exists; integrate against it.

---

You are a senior frontend engineer. Build a production-ready **storefront + admin UI** for the single-vendor e-commerce backend in this repository.

The backend is a NestJS modular monolith. This document is the **authoritative client contract**. Prefer live OpenAPI at `/api/docs` when Swagger is enabled, but if docs and this file disagree on product rules, **this file and the running API win**.

## 0. Scope and goals

Build:

1. **Customer storefront** — browse, search, cart, checkout, pay (Paystack / COD / invoice), account, orders, wishlist, reviews, notifications.
2. **Admin console** — catalog, inventory, orders/fulfillment/refunds, coupons, shipping methods, customers, reviews moderation, stats, audit logs, image uploads.

Do **not**:

- Call Paystack webhooks from the browser (`POST /api/v1/webhooks/payments/paystack`).
- Implement guest cart / guest checkout.
- Store access tokens in cookies unless you deliberately redesign for SSR and update CORS/security with backend approval (current API is **Bearer JSON**, no auth cookies).
- Trust client-side price math for charging — always display API totals; Paystack confirms payment via webhook server-side.
- Add `tax` on top of `total` (prices are **tax-inclusive**).

## 1. Locked product decisions (non-negotiable)

| Decision | Locked choice |
|---|---|
| Auth | Authenticated customers only. No guest cart. Register → verify email → login |
| Purchasable unit | `ProductVariant` is the SKU. Cart/order lines use `variantId` |
| Money | Decimal strings with 2 places (e.g. `"19.99"`). Never floats for money in API payloads |
| Store base currency | **Default currency** in DB (`isDefault: true`). Catalog prices stored in that currency |
| Display currency | `?currency=` **or** `Accept-Currency` (query wins) |
| Payment currency | Optional `paymentCurrency` on checkout; snapshotted onto the order |
| Rate convention | **1 BASE = X TARGET** (`rateFromBase` on each currency; admin-managed) |
| Tax | Tax-inclusive B2C. `tax` is informational — do not add to total |
| Payments | Paystack (NGN), payment on delivery, pay by invoice (non-NGN); webhook/admin confirm is source of truth for PAID |
| Idempotency | Required header `Idempotency-Key` on create order, initiate payment, admin refund |
| Roles | `CUSTOMER` \| `ADMIN` |
| IDs | `cuid()` strings |

## 2. Recommended stack (default unless the human specifies otherwise)

- **Next.js App Router** (or Vite + React if SSR is not required)
- TypeScript strict
- TanStack Query for server state
- Zod for response/request parsing at the client boundary
- Paystack Inline/Popup or redirect via `authorizationUrl` for NGN checkouts
- Accessible forms; mobile-first storefront
- Optional: OpenAPI-generated client from `/api/docs-json` when Swagger is enabled

Match `CORS_ORIGINS` / `FRONTEND_URL` in backend `.env` (defaults include `http://localhost:5173`).

## 2.1 Required deep-link routes (email contracts)

The API builds email links as `{FRONTEND_URL}{path}?token=...`. These paths are **locked** — implement them exactly:

| Email template | Frontend path | Query | Then call |
|---|---|---|---|
| `email-verification` | `/verify-email` | `?token=` | `POST /auth/verify-email` `{ token }` |
| `password-reset` | `/reset-password` | `?token=` | `POST /auth/reset-password` `{ token, password }` |
| `email-change` | `/confirm-email-change` | `?token=` | `POST /auth/confirm-email-change` `{ token }` |

After success: verify → login CTA; reset → login; email-change → re-login (sessions may be invalidated).

## 2.2 Recommended information architecture (routes)

### Storefront

| Route | Purpose | Auth |
|---|---|---|
| `/` | Home / featured catalog | Public |
| `/products` | Catalog + search (`q`), filters, infinite scroll | Public |
| `/products/[slug]` | PDP: variants, images, reviews, add-to-cart / wishlist | Public (mutations auth) |
| `/categories/[slug]` | Category browse | Public |
| `/collections/[slug]` | Collection browse (resolved membership) | Public |
| `/cart` | Cart + coupon | Bearer |
| `/checkout` | Address, shipping, preview, place order | Bearer + verified |
| `/checkout/pay/[orderId]` | Paystack redirect / resume | Bearer |
| `/checkout/invoice/[orderId]` | Invoice bank/mobile money instructions | Bearer |
| `/orders` | Order history | Bearer |
| `/orders/[id]` | Order detail, cancel, return, tracking | Bearer |
| `/wishlist` | Wishlist | Bearer |
| `/custom-request` | Standalone custom request (name + email/phone + text/images) | Public |
| `/products/[slug]` custom request CTA | Product-linked custom request (optional notes/images) | Public |
| `/custom-request/[id]` | Thank-you / status lookup by id | Public |
| `/account` | Profile, password, email change | Bearer |
| `/account/addresses` | Address book | Bearer |
| `/account/sessions` | Active sessions | Bearer |
| `/account/notifications` | In-app notifications | Bearer |
| `/login`, `/register` | Auth | Public |
| `/verify-email`, `/reset-password`, `/confirm-email-change` | Token deep links | Public |
| `/forgot-password` | Request reset | Public |

### Admin (`role === 'ADMIN'`)

| Route | Purpose |
|---|---|
| `/admin` | Stats dashboard |
| `/admin/products`, `/admin/products/[id]` | Catalog CRUD, variants, options, images |
| `/admin/categories` | Category tree CRUD |
| `/admin/collections`, `/admin/collections/[id]` | Collections (manual + smart rules, tags) |
| `/admin/inventory` | Adjust + low-stock |
| `/admin/orders`, `/admin/orders/[id]` | Fulfillment, ship, refund, CSV export |
| `/admin/coupons` | Coupon CRUD |
| `/admin/shipping` | Shipping methods CRUD |
| `/admin/customers`, `/admin/customers/[id]` | Customer management |
| `/admin/reviews` | Moderation |
| `/admin/custom-requests`, `/admin/custom-requests/[id]` | Intake queue; status + admin notes |
| `/admin/currencies` | Supported currencies, exchange rates, default currency |
| `/admin/audit` | Audit log viewer |

Gate `/admin/*` client-side; always rely on API `403` as source of truth.

## 3. Environment (frontend)

```text
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000/api/v1
# Optional if using Paystack Popup (redirect flow needs no public key)
# NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY=pk_test_...
NEXT_PUBLIC_DEFAULT_CURRENCY=USD
```

Backend also needs `PAYSTACK_SECRET_KEY` and `PAYSTACK_WEBHOOK_SECRET`.

### Checkout body

```ts
{
  shippingMethodId: string;
  shippingAddress: OrderAddressInput;
  billingAddress?: OrderAddressInput;
  customerNote?: string;
  paymentCurrency?: string;
  paymentMethod: 'PAYMENT_ON_DELIVERY' | 'PAYSTACK' | 'INVOICE';
}
```

Rules: `PAYSTACK` only when currency is `NGN`; `INVOICE` only when currency is not `NGN`; `PAYMENT_ON_DELIVERY` always.

### Payments

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/orders/:id/payments` | Bearer | **Idempotency-Key**; returns `{ payment, authorizationUrl, accessCode, clientSecret, reused, instructions }` |
| GET | `/orders/:id/payment-instructions` | Bearer | Invoice orders — bank/mobile money + reference |
| GET | `/payments/:id` | Bearer | `PublicPayment` |
| POST | `/webhooks/payments/paystack` | — | **FORBIDDEN for frontend** |
| GET/PUT | `/admin/payment-instructions` | Admin | Manage bank/mobile money details |
| POST | `/admin/orders/:id/confirm-payment` | Admin | COD / invoice → PAID |

Paystack: redirect to `authorizationUrl`. Invoice: show `/checkout/invoice/:orderId` and email link. COD: go to order detail.

Set backend `FRONTEND_URL` to the storefront origin (e.g. `http://localhost:5173` or your Next origin) and include that origin in `CORS_ORIGINS`.

## 4. Global HTTP conventions

### 4.1 Base URL

All routes below are under:

```text
{API_ORIGIN}/{API_PREFIX}
```

Default: `http://localhost:3000/api/v1`

Swagger UI (non-prod): `http://localhost:3000/api/docs`

### 4.2 Success envelope

Almost every JSON response:

```ts
{
  statusCode: number;
  success: true;
  message: string;          // "Success" | "Resource created" | "No content"
  data?: T | null;
  meta?: Record<string, unknown>; // present for some list endpoints
  timestamp: string;        // ISO
  requestId?: string;
}
```

**Client rule:** always read business payload from `response.data` (and `response.meta` when present). Never assume the root object is the entity.

### 4.3 Error envelope

```ts
{
  statusCode: number;
  success: false;
  message: string;
  code?: string;            // UPPER_SNAKE machine code
  errors?: unknown;         // validation details
  timestamp: string;
  requestId?: string;
}
```

Map `code` for UX (toast / inline). Show `message` to humans. Log `requestId`.

### 4.4 Envelope quirks

| Pattern | How it appears |
|---|---|
| Plain object/array return | Entire value in `data` |
| Handler `{ data, meta }` (orders lists) | List in envelope `data`; pagination in envelope `meta` |
| Handler `{ items, nextCursor, hasMore, … }` | Whole object nested under `data` |
| `204 No Content` | Empty / null `data` |
| CSV export | **No** JSON envelope — download file |
| Media product file | **302** redirect — follow or use returned URLs |

### 4.5 Headers the client must send

| Header | When |
|---|---|
| `Authorization: Bearer <accessToken>` | All non-`@Public` routes |
| `Content-Type: application/json` | JSON bodies |
| `Idempotency-Key: <uuid-or-cuid>` | `POST /orders`, `POST /orders/:id/payments`, `POST /admin/orders/:id/refunds` |
| `Accept-Currency: GBP` | Optional display conversion (or use `?currency=`) |
| `X-Request-Id` | Optional; echoed back for support |

**Idempotency rules:**

- Generate one key per user action (e.g. “Place order” click). Reuse the same key on retry of the **same** request body.
- Different body + same key → `IDEMPOTENCY_KEY_REUSE_MISMATCH`.
- Concurrent same key → `IDEMPOTENCY_KEY_IN_FLIGHT` — retry with backoff.

### 4.6 Validation

Backend `ValidationPipe`: whitelist + forbid non-whitelisted. Extra fields → `400` `VALIDATION_ERROR`.

### 4.7 Throttling

Global ~100 req / 60s (configurable). Auth endpoints tighter (register/login/forgot/reset/verify/resend ≈ **5/min**; refresh ≈ **20/min**). On `429`, backoff and show a calm message.

### 4.8 CORS

Allowlist only. Credentials enabled on API. With Bearer-in-`localStorage`/`sessionStorage`/memory, cookies are not required for auth — but origin must still be listed.

---

## 5. Auth & session contract

### 5.1 Token model

| Token | Type | Storage (recommended) | Use |
|---|---|---|---|
| `accessToken` | JWT (`typ: "access"`) | Memory preferred; else sessionStorage | `Authorization` header |
| `refreshToken` | Opaque string (≥20 chars) | Secure storage; never log | `POST /auth/refresh` body |

**No auth cookies.** Do not expect `Set-Cookie` for sessions.

Token payload from login/refresh:

```ts
{
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: string; // e.g. "15m"
}
```

Login also returns `user`:

```ts
{
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: 'CUSTOMER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
  emailVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
```

### 5.2 Mandatory auth flows

```text
Register ──► show “check your email”
                │
                ▼
         POST /auth/verify-email { token }
                │
                ▼
              Login ──► store tokens + user
```

- **Register does not return tokens** and does not log the user in.
- Unverified login → `401` `EMAIL_NOT_VERIFIED`.
- Forgot/resend/register messages are **anti-enumeration** (generic success). Never branch UX on “email exists.”

### 5.3 Refresh & logout

1. On `401` from an authenticated call (except login), try **one** `POST /auth/refresh` with `{ refreshToken }`.
2. On success, replace both tokens (refresh is rotated).
3. On `INVALID_REFRESH_TOKEN` / `REFRESH_TOKEN_REUSE` / `REFRESH_TOKEN_EXPIRED` → clear session and send to login. **Reuse may revoke the whole session family** — treat as forced logout.
4. Logout: `POST /auth/logout` with `{ refreshToken }` and/or Bearer access → expect `204`.

Password change, email confirm, and revoke-all bump session generation — **force re-login**.

### 5.4 Password policy (client validation mirror)

- Length 8–128
- At least one letter and one digit
- Reject common passwords (mirror server list where practical)

### 5.5 Role gates

- Storefront: any authenticated user with `status: ACTIVE`.
- Admin console: `role === 'ADMIN'` only. Non-admin → `403`. Unauthenticated → `401`.
- Admins may use customer cart/checkout endpoints if desired; product UX can still separate apps.

---

## 6. Money, currency, and display rules

1. Parse money as **strings**; format with `Intl.NumberFormat` using the response `currency`.
2. Catalog/cart may return both display and base fields, e.g. `price` + `priceBase`, `exchangeRate`, `currency`, `baseCurrency`.
3. At checkout, send `paymentCurrency` if the shopper pays in a non-base currency supported by `GET /currencies`.
4. After order create, **never recalculate** totals client-side for payment — use order `totalAmount` / `currency`.
5. Tax-inclusive: UI may show “includes tax” using `tax` / `taxRate`, but checkout total = API `total` / `totals.total`.

---

## 7. Pagination

### Cursor (catalog, reviews, notifications, customer/admin orders)

Query: `cursor?: string`, `limit?: number` (1–100, default 20).

Shapes:

- Nested under `data`: `{ items, nextCursor, hasMore, … }`
- Or orders: envelope `data` = array, `meta: { cursor, hasMore }`

### Offset (admin customers/products/audit)

Query: `page` (default 1), `pageSize` (1–100, default 20) → `{ items, page, pageSize, total, totalPages }` under `data`.

`GET /admin/products` also accepts optional `q` (search name, slug, or variant SKU).

---

## 8. Domain status machines (UI)

### OrderStatus

```text
PAYMENT_PENDING → PAID → PROCESSING → SHIPPED → DELIVERED
Also: CANCELLED | REFUND_PENDING | PARTIALLY_REFUNDED | REFUNDED
```

| Action | Allowed when |
|---|---|
| Customer cancel | `PAYMENT_PENDING` only |
| Customer return request | `PAID` \| `PROCESSING` \| `SHIPPED` \| `DELIVERED` → `REFUND_PENDING` |
| Pay | `PAYMENT_PENDING` |
| Admin ship | typically after paid/processing (server validates) |

Reservation TTL defaults to **30 minutes** (`PAYMENT_RESERVATION_TTL_MINUTES`). Unpaid orders can expire → cancelled + stock released. Poll or refresh order detail after payment.

### PaymentStatus

`REQUIRES_ACTION` | `PENDING` | `SUCCEEDED` | `FAILED` | `CANCELLED` | `REFUNDED` | `PARTIALLY_REFUNDED`

### Reviews

Customer submit/edit → status `PENDING` until admin `APPROVED` (or `REJECTED` / `HIDDEN`). Public list shows approved reviews only.

### Product / variant

Public catalog: `ACTIVE` products/variants. Draft/archived not shoppable.

---

## 9. End-to-end user journeys (implement exactly)

### 9.1 Browse & PDP

1. `GET /products` with filters (`q`, `category`, `minPrice`, `maxPrice`, `inStock`, `sort`, cursor, currency).
2. `GET /products/:slug` for PDP; pick a variant (`variantId`).
3. `GET /products/:slug/reviews` for approved reviews.
4. `GET /categories` / `GET /categories/:slug` for nav.

### 9.2 Cart (authenticated)

1. Login required for all cart routes.
2. `POST /cart/items` `{ variantId, quantity }`.
3. Update/delete/clear; apply/remove coupon (`POST|DELETE /cart/coupon`).
4. Respect `purchasable`, `availableQuantity`, `priceChanged`, `couponError` flags in the cart payload.

### 9.3 Checkout

1. Ensure `emailVerifiedAt` set; else block with verify CTA.
2. Load `GET /shipping/methods` (public).
3. Load/create addresses via `/users/me/addresses`.
4. `POST /checkout/preview` with shipping method + address (+ optional `paymentCurrency`, `billingAddress`, `customerNote`).
5. Show preview `totals` / `totalsBase` — do not invent shipping/tax math.
6. `POST /orders` with **same body** + header `Idempotency-Key` → **201**.
7. **Side effect:** cart lines cleared and coupon removed. Update local cart state to empty.
8. Immediately `POST /orders/:id/payments` with a **new** `Idempotency-Key`.
9. If `clientSecret` present → confirm with Stripe.js.
10. If `reused: true` and `clientSecret: null` → poll `GET /orders/:id` / `GET /payments/:id` or show “complete payment in Stripe” recovery UX.
11. On Stripe success, **do not** mark order paid locally until `GET /orders/:id` shows `PAID` (webhook lag). Poll with backoff.

### 9.4 Account

- Profile: `GET|PATCH /users/me`
- Addresses CRUD + default
- Orders list/detail, cancel, return
- Wishlist, notifications (mark read / read-all)
- Sessions list + revoke / revoke-all
- Change password / change email flows

### 9.5 Admin

Separate route group `/admin/*` gated by `role === 'ADMIN'`.

Must cover:

- Stats dashboard
- Products + variants + options/values + images (presign → PUT to storage → register image)
- Categories
- Inventory adjust + low-stock
- Orders list/filter/export CSV, status transitions, shipments, refunds (idempotent)
- Coupons CRUD
- Shipping methods CRUD
- Customers list/detail + disable/enable
- Review moderation
- Audit logs

Image upload sequence (preferred — media library):

1. `POST /admin/media/presign` `{ contentType, extension, filename? }` → `{ uploadUrl, storageKey, publicUrl, maxBytes }`
2. `PUT` binary to `uploadUrl` (S3/MinIO), respecting `maxBytes` / content type
3. `POST /admin/media` `{ storageKey, url, filename, contentType, sizeBytes, alt?, width?, height? }` → `MediaAsset`
4. Attach with `POST /admin/products/:id/images` `{ mediaId, alt?, variantId?, position? }` or `POST /admin/collections/:id/image` `{ mediaId, alt? }`

Legacy product upload (still supported during migration):

1. `POST /admin/uploads/product-images` `{ contentType, extension }` → `{ uploadUrl, storageKey, publicUrl, maxBytes }`
2. `PUT` binary to `uploadUrl`
3. `POST /admin/products/:id/images` `{ storageKey, url, alt?, variantId?, position? }` — also creates/links a `MediaAsset`

Image detach:

- `DELETE /admin/products/:id/images/:imageId` → **204** (detaches product image; keeps library asset when linked)
- Use `image.id` from `GET /admin/products/:id` → `data.images[]`
- Error: `IMAGE_NOT_FOUND` (404) when id/product mismatch
- Deleting the library file itself: `DELETE /admin/media/:id` — **409** `MEDIA_IN_USE` if still referenced

---

## 10. API reference (complete surface)

Unless noted, responses are success envelopes; tables list **logical** `data` (unwrap first).

Auth legend: **Public** | **Bearer** | **Admin**.

### 10.1 Health

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health/live` | Public | `{ status: "ok" }` |
| GET | `/health/ready` | Public | DB/Redis readiness |

### 10.2 Auth

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| POST | `/auth/register` | Public | `{ email, password, firstName?, lastName? }` → **201** `{ message }` — **no tokens** |
| POST | `/auth/login` | Public | `{ email, password }` → `{ user, tokens }` |
| POST | `/auth/refresh` | Public | `{ refreshToken }` → tokens |
| POST | `/auth/logout` | Public* | `{ refreshToken? }` → **204**; Bearer optional but need refresh and/or access |
| POST | `/auth/forgot-password` | Public | `{ email }` → **202** generic |
| POST | `/auth/reset-password` | Public | `{ token, password }` |
| POST | `/auth/verify-email` | Public | `{ token }` |
| POST | `/auth/resend-verification` | Public | `{ email }` → **202** |
| GET | `/auth/me` | Bearer | `PublicUser` |
| POST | `/auth/change-password` | Bearer | `{ currentPassword, newPassword }` |
| GET | `/auth/sessions` | Bearer | session families |
| POST | `/auth/sessions/:familyId/revoke` | Bearer | **204** |
| POST | `/auth/sessions/revoke-all` | Bearer | **204** |
| POST | `/auth/change-email` | Bearer | `{ newEmail, password }` → **202** |
| POST | `/auth/confirm-email-change` | Public | `{ token }` |

Important codes: `INVALID_CREDENTIALS`, `EMAIL_NOT_VERIFIED`, `INVALID_REFRESH_TOKEN`, `REFRESH_TOKEN_REUSE`, `REFRESH_TOKEN_EXPIRED`, `INVALID_RESET_TOKEN`, `INVALID_VERIFICATION_TOKEN`, `INVALID_CURRENT_PASSWORD`, `LOGOUT_CREDENTIALS_REQUIRED`, `INVALID_EMAIL_CHANGE_TOKEN`, `EMAIL_ALREADY_REGISTERED`, `EMAIL_UNCHANGED`, `INVALID_PASSWORD`.

### 10.3 Users / addresses

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/users/me` | Bearer | profile |
| PATCH | `/users/me` | Bearer | `{ firstName?, lastName? }` |
| GET | `/users/me/addresses` | Bearer | `Address[]` |
| POST | `/users/me/addresses` | Bearer | **201** — see address fields below |
| PATCH | `/users/me/addresses/:id` | Bearer | partial |
| DELETE | `/users/me/addresses/:id` | Bearer | **204** soft-delete |
| POST | `/users/me/addresses/:id/default` | Bearer | |

Address body:

```ts
{
  label?: string;
  fullName: string;
  line1: string;
  line2?: string;
  city: string;
  state?: string;
  postalCode: string;
  country: string; // ISO 2-letter, max 2
  phone?: string;
  isDefault?: boolean;
}
```

### 10.4 Catalog

| Method | Path | Auth | Query / notes |
|---|---|---|---|
| GET | `/products` | Public | `cursor, limit, q, category, minPrice, maxPrice, inStock, sort, currency` + `Accept-Currency` |
| GET | `/products/:slug` | Public | currency headers |
| GET | `/categories` | Public | |
| GET | `/categories/:slug` | Public | |
| GET | `/collections` | Public | `cursor, limit` — ACTIVE only |
| GET | `/collections/:slug` | Public | Meta + image |
| GET | `/collections/:slug/products` | Public | Resolved members; `cursor, limit, sort, currency` + `Accept-Currency` |
| GET | `/currencies` | Public | base + rates |
| GET | `/currencies/convert` | Public | `amount`, `to` |
| GET | `/shipping/methods` | Public | active methods |
| GET | `/shipping/methods/:id` | Public | |

`sort`: `newest` | `price_asc` | `price_desc` | `name`.

### 10.5 Cart

All **Bearer**. Currency via query/header.

| Method | Path | Body |
|---|---|---|
| GET | `/cart` | |
| POST | `/cart/items` | `{ variantId, quantity≥1 }` |
| PATCH | `/cart/items/:itemId` | `{ quantity≥1 }` |
| DELETE | `/cart/items/:itemId` | returns cart |
| DELETE | `/cart` | clear |
| POST | `/cart/coupon` | `{ code }` |
| DELETE | `/cart/coupon` | |

Treat HTTP **200 or 201** as success for mutating cart routes.

Cart fields to bind in UI: `items[]`, `itemCount`, `subtotalAmount`, `discountAmount`, `totalAmount` (+ `*Base`), `coupon`, `couponError`, per-line `purchasable`, `availableQuantity`, `priceChanged`.

Codes: `VARIANT_NOT_PURCHASABLE`, `INSUFFICIENT_STOCK`, `CART_ITEM_NOT_FOUND`, `COUPON_*`.

### 10.6 Checkout & orders

All **Bearer**. Verified email required for preview/create.

**Checkout / create body:**

```ts
{
  shippingMethodId: string;
  shippingAddress: OrderAddressInput;
  billingAddress?: OrderAddressInput;
  customerNote?: string;      // ≤1000
  paymentCurrency?: string;   // ISO 4217, ≤3
}
```

| Method | Path | Notes |
|---|---|---|
| POST | `/checkout/preview` | preview totals; no reservation |
| POST | `/orders` | **Idempotency-Key**; **201**; clears cart; reserves stock; `PAYMENT_PENDING` |
| GET | `/orders` | cursor list → `data` + `meta` |
| GET | `/orders/:id` | items, addresses, payments, statusHistory, shipments |
| POST | `/orders/:id/cancel` | `PAYMENT_PENDING` only |
| POST | `/orders/:id/return` | `{ reason? }` → `REFUND_PENDING` |

Codes: `EMAIL_NOT_VERIFIED` (403), `CART_EMPTY`, `CART_ITEM_UNAVAILABLE`, `UNSUPPORTED_CURRENCY`, `SHIPPING_METHOD_NOT_FOUND`, `ORDER_NOT_FOUND`, `ORDER_NOT_CANCELLABLE`, `RETURN_NOT_ALLOWED`, `INVALID_STATUS_TRANSITION`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSE_MISMATCH`, `IDEMPOTENCY_KEY_IN_FLIGHT`.

### 10.7 Payments

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/orders/:id/payments` | Bearer | **Idempotency-Key**; returns `{ payment, clientSecret, reused }` |
| GET | `/payments/:id` | Bearer | `PublicPayment` |
| POST | `/webhooks/payments/stripe` | — | **FORBIDDEN for frontend** |

`PublicPayment`:

```ts
{
  id: string;
  orderId: string;
  provider: string;
  providerPaymentId: string;
  amount: string;     // "12.34"
  currency: string;
  status: PaymentStatus;
  createdAt: string;
  updatedAt: string;
}
```

Stripe confirm: use `clientSecret` with Stripe.js. Never send card numbers to this API.

### 10.8 Reviews / wishlist / notifications / media

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/products/:slug/reviews` | Public | cursor page |
| POST | `/products/:slug/reviews` | Bearer | `{ rating:1-5, title?, body? }` — requires **DELIVERED** purchase |
| PATCH | `/reviews/:id` | Bearer | resets to `PENDING` |
| DELETE | `/reviews/:id` | Bearer | **204** |
| GET | `/wishlist` | Bearer | |
| POST | `/wishlist/items` | Bearer | `{ productId }` |
| DELETE | `/wishlist/items/:productId` | Bearer | **204** |
| GET | `/notifications` | Bearer | cursor |
| PATCH | `/notifications/:id/read` | Bearer | |
| POST | `/notifications/read-all` | Bearer | `{ ok: true }` |
| GET | `/media/products/:file` | Public | **302** |
| GET | `/media/collections/:file` | Public | **302** |
| GET | `/media/library/:file` | Public | **302** |
| GET | `/media/custom-requests/:file` | Public | **302** |

Review codes: `REVIEW_REQUIRES_PURCHASE`, `REVIEW_EXISTS`, `PRODUCT_NOT_FOUND`.

### 10.8.1 Custom requests (Public — no auth required)

Guest intake for product-linked **or** standalone requests. **No pricing / checkout.** Description and images are each optional, but at least one must be present. Contact: `name` required + **at least one of** `email` / `phone`.

| Method | Path | Notes |
|---|---|---|
| POST | `/custom-requests/uploads` | Throttle ~5/min. Body `{ contentType, extension }` → `{ uploadUrl, storageKey, publicUrl, maxBytes }`. Keys under `custom-requests/`. |
| POST | `/custom-requests` | Throttle ~5/min. Create (see body below). Optional Bearer links `userId` if valid access token. |
| GET | `/custom-requests/:id` | Thank-you page; sanitized (no `adminNote`). No public list. |

**Create body:**

```ts
{
  name: string;                 // required
  email?: string;
  phone?: string;               // require email || phone
  description?: string;         // ≤5000
  productId?: string;           // omit = standalone; must be ACTIVE product if set
  images?: { storageKey: string; url: string; position?: number }[]; // max 5
}
```

**Flow:** presign → `PUT` file to `uploadUrl` → `POST /custom-requests` with returned `storageKey`/`url`.

**Statuses (admin-driven):** `NEW` → `IN_REVIEW` → `CONTACTED` | `CLOSED` | `SPAM` (also `NEW` → `SPAM` / `CLOSED`).

Codes: `CUSTOM_REQUEST_CONTACT_REQUIRED`, `CUSTOM_REQUEST_EMPTY`, `CUSTOM_REQUEST_NOT_FOUND`, `PRODUCT_NOT_FOUND`, `INVALID_STORAGE_KEY`, `INVALID_STATUS_TRANSITION`.

### 10.9 Admin (Bearer + ADMIN)

Prefix `/admin`. All require admin role.

| Area | Endpoints |
|---|---|
| Stats | `GET /admin/stats` |
| Audit | `GET /admin/audit-logs` — rows include `description`, `actorName`, `actorEmail`, `actor` (see `docs/AUDIT_LOGS_FRONTEND_CONTRACT.md`) |
| Customers | `GET /admin/customers`, `GET /admin/customers/:id`, `PATCH /admin/customers/:id` `{ status }` |
| Products | CRUD `/admin/products`, variants, options, option-values, images (`POST` prefers `mediaId`; legacy `storageKey`+`url` ok / `DELETE /admin/products/:id/images/:imageId`), `PATCH /admin/variants/:id` `{ optionValueIds }` — optional `tags: string[]` on create/update |
| Media library | `GET/POST /admin/media`, `GET/PATCH/DELETE /admin/media/:id`, `POST /admin/media/presign`, `POST /admin/media/from-url`, `POST /admin/media/bulk-delete` |
| Uploads (legacy) | `POST /admin/uploads/product-images`, `POST /admin/uploads/collection-images` |
| Categories | CRUD `/admin/categories` |
| Tags | `GET /admin/tags?q=`, `POST /admin/tags` `{ name }` |
| Collections | CRUD `/admin/collections`, rules, memberships, image (`mediaId` preferred) |
| Inventory | `POST /admin/inventory/:variantId/adjust` `{ delta, reason }`, `GET /admin/inventory/low-stock` |
| Orders | list/filter, `GET /admin/orders/export.csv` (CSV), detail, `PATCH /admin/orders/:id` `{ status, note?, restock? }`, `POST .../shipments` `{ carrier, trackingNumber, trackingUrl? }`, `POST .../refunds` + **Idempotency-Key** `{ amount, reason?, restock? }` |
| Coupons | CRUD `/admin/coupons` — `type`: `PERCENTAGE` \| `FIXED_AMOUNT` |
| Shipping | CRUD `/admin/shipping-methods` |
| Currencies | `GET/POST/PATCH/DELETE /admin/currencies`, `POST /admin/currencies/:id/set-default` |
| Reviews | `PATCH /admin/reviews/:id` `{ status }` |
| Custom requests | `GET /admin/custom-requests` (`status?`, `q?`, `productId?`, page), `GET /admin/custom-requests/:id`, `PATCH /admin/custom-requests/:id` `{ status?, adminNote? }` |

Soft-deletes return **204**.

### 10.9.1 Store currencies (admin + storefront)

**Public (storefront picker, checkout):**

- `GET /currencies` → `{ baseCurrency, currencies: [{ code, rateFromBase, isBase }], convention }` (enabled only)
- `GET /currencies/convert?amount=&to=` — helper for display

**Admin** (`Bearer` + `ADMIN`):

| Method | Path | Body / notes |
|---|---|---|
| GET | `/admin/currencies` | All currencies (including disabled) |
| POST | `/admin/currencies` | `{ code, name?, rateFromBase, isEnabled? }` — first row becomes default with rate `1` |
| PATCH | `/admin/currencies/:id` | `{ name?, rateFromBase?, isEnabled? }` — default must keep `rateFromBase: "1.000000"` |
| POST | `/admin/currencies/:id/set-default` | Recalculates all `rateFromBase` relative to the new base |
| DELETE | `/admin/currencies/:id` | **204** — cannot delete default or last currency |

```ts
type StoreCurrency = {
  id: string;
  code: string; // ISO 4217
  name: string | null;
  rateFromBase: string; // decimal string, 6 dp — 1 default = rateFromBase units of this code
  isDefault: boolean;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
};
```

On first boot with an empty table, the API seeds currencies from `BASE_CURRENCY` + `CURRENCY_RATES` env (migration/deploy only); after that, admin UI is the source of truth.

### 10.9.1b Media library (admin)

Central file library for product/collection images (and future video/model assets). New UI should use `/admin/media/*` only; legacy `/admin/uploads/*` remains temporarily.

**Auth:** Bearer + `ADMIN`.

**Delete behavior:** Hard-delete is blocked with **409** `MEDIA_IN_USE` while the asset is referenced by a product image or collection. Detach first (`DELETE …/images/:imageId` or `DELETE …/collections/:id/image`), then delete. Bulk delete returns per-id success/failure.

#### Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/admin/media` | List (`page`, `pageSize` default 50, `q`, `kind`, `sort`: `newest`\|`oldest`\|`name`\|`size`) |
| GET | `/admin/media/:id` | Detail including `references[]` |
| POST | `/admin/media/presign` | `{ contentType, extension, filename? }` → `{ uploadUrl, storageKey, publicUrl, maxBytes }` |
| POST | `/admin/media` | Register after PUT (**201**) `{ storageKey, url, filename, contentType, sizeBytes, alt?, width?, height? }` |
| POST | `/admin/media/from-url` | Server fetches URL and stores (**201**) `{ url, filename?, alt? }` |
| PATCH | `/admin/media/:id` | `{ alt?, filename? }` |
| DELETE | `/admin/media/:id` | Delete (**204**); **409** if referenced |
| POST | `/admin/media/bulk-delete` | `{ ids }` → `{ deleted: string[], failed: { id, code }[] }` |

```ts
type MediaKind = 'IMAGE' | 'VIDEO' | 'MODEL' | 'OTHER';

type MediaReference = {
  type: 'product' | 'collection';
  id: string;
  label: string;
};

type MediaAsset = {
  id: string;
  filename: string;
  url: string;
  storageKey: string;
  contentType: string;
  kind: MediaKind;
  extension: string;
  sizeBytes: number;
  alt: string | null;
  width: number | null;
  height: number | null;
  createdAt: string;
  updatedAt: string;
  referenceCount: number;
  references: MediaReference[];
};
```

Error codes: `MEDIA_NOT_FOUND`, `MEDIA_IN_USE`, `INVALID_STORAGE_KEY`, `FILE_TOO_LARGE`, `UNSUPPORTED_CONTENT_TYPE`.

### 10.9.2 Product ↔ category (admin catalog)

**Model rules (locked)**

- A product has **at most one** category (`categoryId: string | null`).
- Category is **optional** on create and update.
- `categoryId` must reference an existing, non-deleted category. There is **no** inline category create on the product endpoints — create the category first (or use an existing one).
- Assign / change / clear category only via `categoryId` on product create/update. Do not invent nested `category: { name }` on the product body.

**Auth:** Bearer + `role === 'ADMIN'` on all `/admin/*` routes below. Public category browse is separate (`GET /categories`).

#### Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/admin/categories` | List all categories (flat). Use for product form category picker. |
| POST | `/admin/categories` | Create a category; use returned `id` as `categoryId`. |
| PATCH | `/admin/categories/:id` | Update category fields. |
| DELETE | `/admin/categories/:id` | Soft-delete (**204**). Does **not** auto-clear `product.categoryId`. After delete, refresh product forms; clearing or reassigning is a separate `PATCH /admin/products/:id`. |
| GET | `/admin/products` | Offset page of products (`page`, `pageSize`, optional `q`); each item includes nested `category`. |
| GET | `/admin/products/:id` | Product detail including nested `category` + `images[]` (use `images[].id` for delete). |
| POST | `/admin/products` | Create product; optional `categoryId`. |
| PATCH | `/admin/products/:id` | Partial update; set / clear `categoryId`. |
| POST | `/admin/products/:id/images` | Attach image. Preferred `{ mediaId, alt?, variantId?, position? }`. Legacy `{ storageKey, url, alt?, variantId?, position? }` still works and links a library asset. |
| DELETE | `/admin/products/:id/images/:imageId` | Detach image (**204**). Keeps library asset when linked; deletes orphaned legacy storage only. |
| GET | `/categories` | Public flat list (storefront nav). |
| GET | `/categories/:slug` | Public category + children. |
| GET | `/products?category=` | Public catalog filter by category **slug or id**. |

#### TypeScript shapes (admin)

```ts
type ProductStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';

type CategoryRef = {
  id: string;
  name: string;
  slug: string;
};

type Category = CategoryRef & {
  description: string | null;
  parentId: string | null;
  position: number;
  createdAt?: string; // ISO — present on admin create/update response
  updatedAt?: string;
  deletedAt?: string | null;
};

type CreateCategoryInput = {
  name: string;           // required, 1–120
  slug?: string;          // optional; server slugifies from name if omitted
  description?: string;   // max 2000
  parentId?: string;      // existing category id
  position?: number;      // default 0, >= 0
};

type UpdateCategoryInput = Partial<CreateCategoryInput>;

type CreateDefaultVariantInput = {
  sku: string;            // required, 1–64
  price: string;          // required decimal string, e.g. "19.99"
  compareAtPrice?: string;
  title?: string;         // default "Default" on create
  onHandQuantity?: number; // default 0
  weightGrams?: number;
  lowStockThreshold?: number; // default 5
};

type CreateProductInput = {
  name: string;           // required, 1–200
  slug?: string;
  description?: string;
  status?: ProductStatus; // default DRAFT
  categoryId?: string;    // optional existing category id
  seoTitle?: string;
  seoDescription?: string;
  defaultVariant: CreateDefaultVariantInput; // required
  additionalVariants?: CreateDefaultVariantInput[];
};

type UpdateProductInput = {
  name?: string;
  slug?: string;
  description?: string;
  status?: ProductStatus;
  /** Assign category. Pass `null` or `""` to clear. Omit to leave unchanged. */
  categoryId?: string | null;
  seoTitle?: string;
  seoDescription?: string;
  defaultVariant?: CreateDefaultVariantInput; // optional on update
};

/** Nested on create/update (productsService.mapProduct) and list/detail admin responses */
type AdminProductCategoryFields = {
  categoryId: string | null;
  category: CategoryRef | null;
};
```

#### Request / response examples

**1. Load picker options**

`GET /admin/categories` → `data: Category[]` (flat; build tree client-side with `parentId` if needed).

**2. Create category (when user adds a new one from the product form)**

```http
POST /admin/categories
Authorization: Bearer <accessToken>
Content-Type: application/json

{ "name": "T-Shirts", "parentId": "<optional-parent-id>" }
```

Success `data`:

```ts
{
  id: string;
  name: "T-Shirts";
  slug: "t-shirts";       // server-generated if omitted
  description: null;
  parentId: string | null;
  position: 0;
  deletedAt: null;
  createdAt: string;
  updatedAt: string;
}
```

Then pass `data.id` as `categoryId` on the product request. Prefer: create category → invalidate categories query → select new id on the product form → submit product. Do **not** send category name on the product body.

**3. Create product with category**

```http
POST /admin/products
Authorization: Bearer <accessToken>
Content-Type: application/json

{
  "name": "Classic Tee",
  "status": "DRAFT",
  "categoryId": "clxcategory000000000001",
  "defaultVariant": {
    "sku": "TEE-001",
    "price": "29.99",
    "onHandQuantity": 100
  }
}
```

Success `data` includes at least:

```ts
{
  id: string;
  name: "Classic Tee";
  slug: string;
  status: "DRAFT";
  categoryId: "clxcategory000000000001";
  category: { id: string; name: string; slug: string };
  // …variants, images, seo, currency fields from mapper…
}
```

Omit `categoryId` (or leave unset) for uncategorized products → `categoryId: null`, `category: null`.

**4. Update / clear category**

```http
PATCH /admin/products/:id
Authorization: Bearer <accessToken>
Content-Type: application/json

{ "categoryId": "clxcategory000000000002" }
```

Clear:

```json
{ "categoryId": null }
```

(empty string `""` also clears). Omitting `categoryId` leaves the current assignment unchanged.

**5. Prefill edit form**

`GET /admin/products/:id` → use `data.categoryId` (and `data.category` for display label) as the select value.

#### Admin UI requirements

| Screen | Behavior |
|---|---|
| `/admin/products` (new) | Category select (optional). Options from `GET /admin/categories`. Optional “Create category” that calls `POST /admin/categories`, then selects the new id. Submit `POST /admin/products` with `categoryId` when chosen. |
| `/admin/products/[id]` (edit) | Same select; show current `category`. Save via `PATCH` with `categoryId` or `null` to clear. |
| `/admin/categories` | Full CRUD for the tree (name, slug, parent, position). Soft-delete returns **204**. |

#### Error codes (map to form UX)

| Code | HTTP | When | UX |
|---|---|---|---|
| `CATEGORY_NOT_FOUND` | 404 | Unknown / deleted `categoryId` (or `parentId`) | “Category not found — refresh the list” |
| `CATEGORY_SLUG_TAKEN` | 409 | Category slug conflict | Rare (server auto-suffixes); show message |
| `INVALID_PARENT` | 409 | Category `parentId === id` | Block self-parent |
| `PRODUCT_NOT_FOUND` | 404 | Bad product id on update | Navigate away / toast |
| `PRODUCT_CONFLICT` | 409 | Product slug unique conflict | Ask for different slug |
| `VALIDATION_ERROR` | 400 | Missing `defaultVariant`, bad types, etc. | Inline field errors from `errors` |

#### Storefront (read-only category usage)

- Nav: `GET /categories` (public).
- Browse: `GET /products?category=<slug-or-id>` (public).
- PDP / list items expose `categoryId` + `category` when assigned — link to `/categories/[slug]`.

### 10.9.3 Collections (Shopify-parity)

**Model rules (locked)**

- Membership = `(products matching rules) ∪ manual INCLUDEs − EXCLUDEs`.
- `disjunctive: false` → product must match **ALL** rules; `true` → match **ANY** rule.
- Pure manual = no rules, only `INCLUDE` rows. Pure smart = rules only (+ optional excludes). Mixed is allowed.
- Rule columns: `TITLE | CATEGORY | STATUS | TAG | PRICE | COMPARE_AT_PRICE | INVENTORY_STOCK`.
- Numeric columns only allow `EQUALS | NOT_EQUALS | GREATER_THAN | LESS_THAN`.
- `CATEGORY` / `TAG` condition accepts id, slug, or (for TAG) name.
- Product tags are a separate M2M; set via `tags: string[]` on product create/update (replace semantics on update).
- Sales channels are **out of scope**.

**Auth:** Bearer + `ADMIN` on `/admin/*`. Public browse is `GET /collections*`.

#### Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/admin/collections` | Offset list (`page`, `pageSize`, optional `q`, `status`) |
| POST | `/admin/collections` | Create `{ title, slug?, description?, status?, sortOrder? }` |
| GET | `/admin/collections/:id` | Detail + rules + memberships + `resolvedCount` |
| PATCH | `/admin/collections/:id` | Partial update (incl. `disjunctive`, `sortOrder`, `status`) |
| DELETE | `/admin/collections/:id` | Soft-delete (**204**) |
| PUT | `/admin/collections/:id/rules` | Replace rules + optional `disjunctive` |
| PUT | `/admin/collections/:id/products` | Replace INCLUDE/EXCLUDE set |
| GET | `/admin/collections/:id/products` | Resolved members preview (`status[]`, `q`, offset) |
| POST | `/admin/uploads/collection-images` | Legacy presign `{ contentType, extension }` |
| POST | `/admin/collections/:id/image` | Attach. Preferred `{ mediaId, alt? }`. Legacy `{ storageKey, url, alt? }` still works. |
| DELETE | `/admin/collections/:id/image` | Detach image; keeps library asset |
| GET | `/admin/tags` | Tag autocomplete (`q`, `limit`) |
| POST | `/admin/tags` | Create `{ name }` |
| GET | `/collections` | Public ACTIVE list |
| GET | `/collections/:slug` | Public meta |
| GET | `/collections/:slug/products` | Public resolved products |

```ts
type CollectionStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
type CollectionSortOrder = 'MANUAL' | 'NEWEST' | 'PRICE_ASC' | 'PRICE_DESC' | 'NAME';
type CollectionRuleColumn =
  | 'TITLE'
  | 'CATEGORY'
  | 'STATUS'
  | 'TAG'
  | 'PRICE'
  | 'COMPARE_AT_PRICE'
  | 'INVENTORY_STOCK';
type CollectionRuleRelation =
  | 'EQUALS'
  | 'NOT_EQUALS'
  | 'CONTAINS'
  | 'NOT_CONTAINS'
  | 'STARTS_WITH'
  | 'ENDS_WITH'
  | 'GREATER_THAN'
  | 'LESS_THAN';
type CollectionMembershipKind = 'INCLUDE' | 'EXCLUDE';

type Tag = { id: string; name: string; slug: string };

type Collection = {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  status: CollectionStatus;
  imageUrl: string | null;
  imageAlt: string | null;
  disjunctive: boolean;
  sortOrder: CollectionSortOrder;
  createdAt: string;
  updatedAt: string;
};

type CollectionRule = {
  id: string;
  column: CollectionRuleColumn;
  relation: CollectionRuleRelation;
  condition: string;
  position: number;
};

type CreateCollectionInput = {
  title: string;
  slug?: string;
  description?: string;
  status?: CollectionStatus;
  sortOrder?: CollectionSortOrder;
};

type ReplaceCollectionRulesInput = {
  disjunctive?: boolean;
  rules: Array<{
    column: CollectionRuleColumn;
    relation: CollectionRuleRelation;
    condition: string;
    position?: number;
  }>;
};

type ReplaceCollectionProductsInput = {
  products: Array<{
    productId: string;
    kind: CollectionMembershipKind;
    position?: number;
  }>;
};
```

**Admin UI flow (mirrors Shopify Add collection):**

1. Create collection → set title/description/status.
2. Presign collection image → PUT → attach image.
3. Optionally set rules (`PUT .../rules`) and/or manual products (`PUT .../products`).
4. Preview resolved members via `GET .../products?status=ACTIVE&status=DRAFT&...`.
5. Publish with `status: ACTIVE`.

| Code | HTTP | When |
|---|---|---|
| `COLLECTION_NOT_FOUND` | 404 | Unknown / deleted collection |
| `COLLECTION_SLUG_TAKEN` | 409 | Slug conflict |
| `INVALID_COLLECTION_RULE` | 400 | Bad column/relation/condition |
| `INVALID_COLLECTION_MEMBERSHIP` | 400 | Duplicate product in membership set |
| `PRODUCT_NOT_FOUND` | 404 | Unknown product id in membership |
| `TAG_NAME_TAKEN` | 409 | Tag name conflict (rare) |
| `INVALID_STORAGE_KEY` | 400 | Image key not under `collections/` |

#### Storefront

- Nav / landing: `GET /collections`.
- Collection page: `GET /collections/:slug` + `GET /collections/:slug/products`.
- Product cards include `tags: Tag[]`.

---

## 11. Client architecture requirements

1. **Single API client** — base URL, envelope unwrap, auth header injection, refresh-once interceptor, typed errors (`code`).
2. **Idempotency helper** — stable key per intentional mutation; new key after success or after body change.
3. **Auth store** — user + tokens; hydrate safely; clear on forced logout.
4. **Currency store** — selected display currency; send on catalog/cart requests; checkout `paymentCurrency` explicit.
5. **Cart invalidation** — after order create, force empty cart query.
6. **Payment polling** — after Stripe `confirmPayment`, poll order until `PAID` or timeout with “payment processing” state.
7. **Admin route guard** — role check client-side + rely on API 403.
8. **Never** persist raw card data; never call webhook routes; never soft-trust `success: true` without checking HTTP status.

## 11.1 Canonical TypeScript shapes (client boundary)

Parse API `data` with Zod (or equivalent). Money fields are **decimal strings**.

```ts
type Money = string; // "19.99"

type PublicUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: 'CUSTOMER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
  emailVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: string; // e.g. "15m"
};

type ProductImage = {
  id: string;
  url: string;
  alt: string | null;
  position: number;
  variantId: string | null;
  width: number | null;
  height: number | null;
};

type CategoryRef = {
  id: string;
  name: string;
  slug: string;
};

type Category = CategoryRef & {
  description: string | null;
  parentId: string | null;
  position: number;
};

type ProductStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';

type CreateDefaultVariantInput = {
  sku: string;
  price: Money;
  compareAtPrice?: Money;
  title?: string;
  onHandQuantity?: number;
  weightGrams?: number;
  lowStockThreshold?: number;
};

/** POST /admin/products */
type CreateProductInput = {
  name: string;
  slug?: string;
  description?: string;
  status?: ProductStatus;
  categoryId?: string;
  seoTitle?: string;
  seoDescription?: string;
  tags?: string[]; // tag names; upserted
  defaultVariant: CreateDefaultVariantInput;
  additionalVariants?: CreateDefaultVariantInput[];
};

/** PATCH /admin/products/:id — omit categoryId to leave unchanged; null | "" clears */
type UpdateProductInput = {
  name?: string;
  slug?: string;
  description?: string;
  status?: ProductStatus;
  categoryId?: string | null;
  seoTitle?: string;
  seoDescription?: string;
  tags?: string[]; // replace all tags; [] clears
  defaultVariant?: CreateDefaultVariantInput;
};

/** POST /admin/categories */
type CreateCategoryInput = {
  name: string;
  slug?: string;
  description?: string;
  parentId?: string;
  position?: number;
};

type PublicVariant = {
  id: string;
  sku: string;
  title: string | null;
  price: Money;
  priceBase: Money;
  compareAtPrice: Money | null;
  compareAtPriceBase: Money | null;
  onHandQuantity: number;
  reservedQuantity: number;
  availableQuantity: number;
  isDefault: boolean;
  status: 'ACTIVE' | 'DISABLED';
  weightGrams: number | null;
};

type CartLine = {
  id: string;
  variantId: string;
  quantity: number;
  unitPrice: Money;
  unitPriceBase: Money;
  lineTotal: Money;
  lineTotalBase: Money;
  availableQuantity: number;
  purchasable: boolean;
  priceChanged: boolean;
  sku: string;
  title: string | null;
  product: { id: string; name: string; slug: string };
  image: ProductImage | null;
};

type CartView = {
  id: string;
  items: CartLine[];
  itemCount: number;
  currency: string;
  baseCurrency: string;
  exchangeRate: string;
  subtotalAmount: Money;
  discountAmount: Money;
  totalAmount: Money;
  subtotalAmountBase: Money;
  discountAmountBase: Money;
  totalAmountBase: Money;
  coupon: { id: string; code: string; type: string; value: Money } | null;
  couponError: string | null;
};

type CheckoutPreview = {
  items: CartLine[];
  shippingMethod: { id: string; name: string; price: Money; priceBase: Money };
  shippingAddress: OrderAddressInput;
  billingAddress: OrderAddressInput;
  coupon: CartView['coupon'];
  currency: string;
  baseCurrency: string;
  exchangeRate: string;
  convention: '1_BASE_EQUALS_X_TARGET';
  taxInclusive: true;
  totals: {
    subtotal: Money;
    discount: Money;
    shipping: Money;
    tax: Money;
    total: Money;
    currency: string;
    taxRate: string;
  };
  totalsBase: {
    subtotal: Money;
    discount: Money;
    shipping: Money;
    tax: Money;
    total: Money;
    currency: string;
  };
};

type OrderAddressInput = {
  fullName: string;
  line1: string;
  line2?: string;
  city: string;
  state?: string;
  postalCode: string;
  country: string; // ISO-3166-1 alpha-2
  phone?: string;
};

type OrderStatus =
  | 'PAYMENT_PENDING'
  | 'PAID'
  | 'PROCESSING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'REFUND_PENDING'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED';

type PaymentStatus =
  | 'REQUIRES_ACTION'
  | 'PENDING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

type PublicPayment = {
  id: string;
  orderId: string;
  provider: string;
  providerPaymentId: string;
  amount: Money;
  currency: string;
  status: PaymentStatus;
  createdAt: string;
  updatedAt: string;
};

type InitiatePaymentResult = {
  payment: PublicPayment;
  clientSecret: string | null;
  reused: boolean;
};
```

Password denylist to mirror server-side (reject before submit):

`password1`, `password123`, `qwerty123`, `abc12345`, `letmein1`, `welcome1`, `admin123`, `passw0rd`, `iloveyou1`, `12345678a`

## 11.2 Machine error codes (map to UX)

| Code | Typical HTTP | UX guidance |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Inline field errors from `errors` |
| `UNAUTHORIZED` | 401 | Refresh once; else login |
| `FORBIDDEN` | 403 | “You don’t have access” |
| `NOT_FOUND` | 404 | Not found page / toast |
| `INTERNAL_ERROR` | 500 | Generic failure + `requestId` |
| `INVALID_CREDENTIALS` | 401 | Wrong email/password |
| `EMAIL_NOT_VERIFIED` | 401/403 | Block + resend verification CTA |
| `ACCOUNT_DISABLED` | 403 | Contact support |
| `INVALID_REFRESH_TOKEN` / `REFRESH_TOKEN_EXPIRED` / `REFRESH_TOKEN_REUSE` | 401 | Force logout |
| `INVALID_RESET_TOKEN` / `INVALID_VERIFICATION_TOKEN` / `INVALID_EMAIL_CHANGE_TOKEN` | 400 | Link expired; request new |
| `INVALID_CURRENT_PASSWORD` / `INVALID_PASSWORD` | 400 | Form error |
| `EMAIL_UNCHANGED` / `EMAIL_ALREADY_REGISTERED` | 400 | Form error |
| `LOGOUT_CREDENTIALS_REQUIRED` | 400 | Send refresh and/or Bearer |
| `VARIANT_NOT_PURCHASABLE` / `INSUFFICIENT_STOCK` / `CART_ITEM_NOT_FOUND` | 400 | Refresh cart; adjust qty |
| `CART_EMPTY` / `CART_ITEM_UNAVAILABLE` | 400 | Block checkout |
| `COUPON_NOT_FOUND` / `COUPON_INACTIVE` / `COUPON_NOT_STARTED` / `COUPON_EXPIRED` / `COUPON_MIN_SUBTOTAL` / `COUPON_MAX_REDEMPTIONS` / `COUPON_USER_LIMIT` | 400 | Show `couponError` / toast |
| `UNSUPPORTED_CURRENCY` | 400 | Fall back to base currency |
| `SHIPPING_METHOD_NOT_FOUND` | 404 | Refresh shipping list |
| `ORDER_NOT_FOUND` / `ORDER_NOT_CANCELLABLE` / `ORDER_NOT_PAYABLE` / `RETURN_NOT_ALLOWED` / `INVALID_STATUS_TRANSITION` | 4xx | Disable action; refresh order |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | Client bug — always send key |
| `IDEMPOTENCY_KEY_REUSE_MISMATCH` | 409 | New key for new body |
| `IDEMPOTENCY_KEY_IN_FLIGHT` | 409 | Backoff retry same key |
| `PAYMENT_NOT_FOUND` / `INVALID_REFUND_AMOUNT` / `REFUND_EXCEEDS_REMAINING` | 4xx | Admin refund UI |
| `REVIEW_REQUIRES_PURCHASE` / `REVIEW_EXISTS` / `REVIEW_NOT_FOUND` | 4xx | Eligibility messaging |
| `WISHLIST_ITEM_EXISTS` / `WISHLIST_ITEM_NOT_FOUND` / `PRODUCT_NOT_FOUND` | 4xx | Idempotent UX |
| `NOTIFICATION_NOT_FOUND` | 404 | Refresh list |
| Admin catalog | `PRODUCT_NOT_FOUND`, `VARIANT_NOT_FOUND`, `CATEGORY_NOT_FOUND`, `OPTION_*`, `IMAGE_NOT_FOUND`, `PRODUCT_CONFLICT`, `INVALID_ADJUSTMENT`, … | Surface message |

## 12. UI surface checklist (minimum viable product)

### Storefront

- [ ] Home / category browse / collection pages / search / PDP with variant picker
- [ ] Currency selector
- [ ] Auth: register, verify, login, forgot/reset, resend verification
- [ ] Account: profile, addresses, sessions, password/email change
- [ ] Cart + coupon
- [ ] Checkout preview → place order → Stripe pay → order confirmation (poll PAID)
- [ ] Orders list/detail, cancel, return
- [ ] Wishlist
- [ ] Notifications
- [ ] Write review when eligible (delivered)
- [ ] Custom request (standalone + product-linked): contact fields, optional text/images, thank-you by id

### Admin

- [ ] Login + role gate
- [ ] Stats
- [ ] Catalog (products/variants/options/images) + categories + tags
- [ ] Collections (manual + smart rules, image, publish)
- [ ] Inventory adjust + low stock
- [ ] Orders (filter, CSV, ship, status, refund)
- [ ] Coupons + shipping methods
- [ ] Customers (disable)
- [ ] Review moderation
- [ ] Custom requests inbox (filter, status transitions, admin notes)
- [ ] Audit log viewer

## 13. Acceptance criteria

The frontend is done when:

1. A new customer can register, verify, login, add a variant to cart, checkout, pay with Stripe test mode, and see the order become `PAID` without manual DB edits.
2. Unverified users cannot login or checkout; UX explains verification.
3. Refresh rotation and reuse handling do not strand the user in a broken half-logged-in state.
4. Idempotent retries of Place order / Pay do not double-charge or create duplicate orders for the same key.
5. Tax is never double-counted in the UI.
6. Admin can create a product with image (presign flow), adjust stock, ship an order, and issue a refund with idempotency.
7. All client calls go through `/api/v1` contracts above; no invented REST shapes.
8. `429` / network failures degrade gracefully.

## 14. Out of scope (v1)

- Guest checkout / cart merge
- Carrier rate shopping APIs
- Multi-vendor marketplace UI
- Full CMS (blog is in scope — see `docs/BLOG_FRONTEND_CONTRACT.md`)
- Native mobile apps (API is reusable later)
- Calling or simulating Stripe webhooks from the browser

## 14.1 Non-functional requirements (frontend)

- **A11y:** keyboard-complete checkout and auth; form labels; focus management on errors; Stripe Element accessible.
- **Perf:** catalog infinite scroll with cursor; image lazy-load; avoid refetch storms (TanStack Query keys).
- **Security:** no tokens in URL (except email deep-link `token` consumed once then cleared); prefer memory for access token; never log tokens/PII in analytics.
- **Resilience:** retry idempotent GETs; backoff on `429` / `IDEMPOTENCY_KEY_IN_FLIGHT`; offline-ish empty states.
- **Observability:** surface `requestId` on fatal errors for support; optional Sentry on the client.
- **i18n-ready:** money via `Intl.NumberFormat(currency)`; copy can stay English in v1.
- **Responsive:** storefront mobile-first; admin usable at ≥1024px.

## 15. Working against this repo

- Backend source of truth for runtime behavior: Nest controllers/DTOs under `src/`.
- Product rules also documented in `docs/MASTER_PROMPT.md` (backend brief).
- Local API typically: `http://localhost:3000/api/v1`.
- Seed admin (if seeded): see `.env.example` `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` (default often `admin@example.com` / `AdminPass1!`).
- Prefer generating a typed client from OpenAPI when Swagger is on; still enforce the journeys and locked decisions in this contract.

---

**End of frontend contract.** Implement the storefront and admin UI exactly against this specification and the live API.

### How to use in a new agent session

Copy this entire file (or everything below the first horizontal rule) into a Cursor/Codex session as the frontend implementation brief. Instruct the agent: *do not invent endpoints, guest cart, or alternate auth; integrate against `api/v1` and this contract.*
