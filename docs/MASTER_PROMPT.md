# Master Prompt: Production Single-Vendor E-Commerce Backend

> **How to use this file:** Copy everything below the line into a new Cursor/Codex agent session as the implementation brief. Do not treat sections as optional. Locked decisions override any impulse to “simplify.”

---

You are a senior backend architect and NestJS engineer. Build a production-grade **single-vendor** e-commerce backend using NestJS, TypeScript, Prisma ORM, and PostgreSQL.

Do not treat this as a basic CRUD project. Design and implement the system using established industry practices for security, scalability, maintainability, performance, reliability, observability, and future extensibility.

Build the application as a **modular monolith**, with strong module boundaries and minimal coupling. Do not introduce microservices unless there is a demonstrated architectural requirement.

## 0. Repository bootstrap (do this first)

The workspace directory is `/Users/jayden/e-commerce` and starts empty (or may only contain this `docs/` folder).

1. Confirm you are working inside `/Users/jayden/e-commerce`.
2. Run `git init` **inside** `/Users/jayden/e-commerce` before any commit.
3. **Never** commit e-commerce files into the parent `/Users/jayden` git repository (it belongs to an unrelated project).
4. Add a proper `.gitignore` (node_modules, dist, .env, coverage, etc.).
5. Create `.env.example` with all required variables; never commit real secrets.

## 1. Engineering principles

- Follow SOLID principles and clean architecture where useful without creating unnecessary abstraction.
- Keep controllers thin.
- Business logic belongs in services/domain layers.
- Prisma access should be isolated in a `database` module / Prisma service — never scattered through controllers.
- Avoid duplicated business logic.
- Prefer explicit, readable code over clever abstractions.
- Design database operations around transactions and consistency.
- Never sacrifice correctness for premature optimization.
- All implementation decisions should consider how the system behaves at 10x, 100x, and 1000x its initial scale.
- When making architectural decisions, prioritize **correctness, security, maintainability, performance, and scalability** in that order.

## 2. Locked product decisions (non-negotiable)

These decisions are already approved. Do **not** change them without explicit human approval.

| Decision | Locked choice |
|---|---|
| Architecture | Modular monolith (NestJS modules), not microservices |
| Auth model | **Authenticated customers only** — every cart and order has a `userId`. No guest checkout, no guest cart tokens, no cart merge |
| Catalog model | **Variant is the SKU**. `Product` is the listing; `ProductVariant` is the purchasable unit (price, SKU, images, inventory). Every product has **at least one variant**. Simple products get a generated default variant |
| Inventory location | Inventory lives **only** on variants — never on the product row |
| Payments | Stripe first, behind a `PaymentProvider` port. Order module must not import Stripe |
| Currency | Single store currency from env (default `GBP`). Money is `Decimal(12,2)`, never `Float` |
| Tax | Tax-inclusive B2C prices; tax rate snapshotted onto the order. No full tax engine in v1 |
| Shipping | Admin-configured methods with price snapshot at checkout. No carrier APIs in v1 |
| Search | PostgreSQL (`pg_trgm` / indexes), not Elasticsearch |
| Object storage | S3-compatible API (MinIO locally; S3/R2 in production). Presigned uploads |
| ORM / DB | Prisma 6 + PostgreSQL 16 |
| IDs | `cuid()` strings |
| Soft delete | Soft-delete `User`, `Product`, `Category`, `Coupon`, `Address`. **Never** soft-delete `Order`, `Payment`, or inventory ledger rows |

## 3. Required infrastructure

Use:

- NestJS 11
- TypeScript (strict)
- Prisma 6
- PostgreSQL 16
- Redis
- BullMQ
- Docker + Docker Compose (api, worker, postgres, redis, minio)
- Swagger/OpenAPI at `/api/docs`
- Zod (or Nest `ConfigModule` + Zod) for environment validation at boot
- Helmet, CORS allowlist, global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`)
- `@nestjs/throttler` with Redis storage
- Pino-style structured logging + `x-request-id` / correlation IDs
- Argon2 for password hashing
- JWT access + refresh tokens

Never hardcode secrets or credentials.

## 4. Module map

```text
src/
├── auth/
├── users/
├── products/
├── categories/
├── inventory/
├── cart/
├── orders/
├── payments/
│   └── providers/          # PaymentProvider port + Stripe adapter
├── shipping/
├── coupons/
├── reviews/
├── wishlist/
├── notifications/
├── admin/
├── search/
├── common/                 # filters, interceptors, pipes, pagination, envelopes
├── database/               # PrismaModule / PrismaService
├── jobs/                   # BullMQ queues, processors (or shared with worker entry)
├── health/
├── storage/                # S3/MinIO presigned upload helpers
├── config/
├── main.ts
└── app.module.ts
```

Worker process = same Docker image, different command (e.g. `node dist/worker.js`). API must be **stateless** (no in-memory session/cart that breaks multi-instance).

## 5. Prisma schema (authoritative — implement exactly)

Create `prisma/schema.prisma` with the following content (adapt generator client path if needed; do not weaken models, enums, indexes, or constraints):

```prisma
generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["fullTextSearch", "postgresqlExtensions"]
}

datasource db {
  provider   = "postgresql"
  url        = env("DATABASE_URL")
  extensions = [pg_trgm]
}

// ─── Enums ───────────────────────────────────────────────────────────────────

enum Role {
  CUSTOMER
  ADMIN
}

enum UserStatus {
  ACTIVE
  DISABLED
}

enum ProductStatus {
  DRAFT
  ACTIVE
  ARCHIVED
}

enum VariantStatus {
  ACTIVE
  DISABLED
}

enum InventoryMovementType {
  RESERVE
  RELEASE
  SALE
  RESTOCK
  ADJUSTMENT
  RETURN
}

enum OrderStatus {
  PAYMENT_PENDING
  PAID
  PROCESSING
  SHIPPED
  DELIVERED
  CANCELLED
  REFUND_PENDING
  PARTIALLY_REFUNDED
  REFUNDED
}

enum OrderAddressType {
  SHIPPING
  BILLING
}

enum PaymentStatus {
  REQUIRES_ACTION
  PENDING
  SUCCEEDED
  FAILED
  CANCELLED
  REFUNDED
  PARTIALLY_REFUNDED
}

enum CouponType {
  PERCENTAGE
  FIXED_AMOUNT
}

enum ReviewStatus {
  PENDING
  APPROVED
  REJECTED
  HIDDEN
}

enum NotificationChannel {
  EMAIL
  IN_APP
}

enum NotificationStatus {
  PENDING
  SENT
  FAILED
  READ
}

// ─── Identity / Auth ─────────────────────────────────────────────────────────

model User {
  id               String    @id @default(cuid())
  email            String    @unique
  passwordHash     String
  firstName        String?
  lastName         String?
  role             Role      @default(CUSTOMER)
  status           UserStatus @default(ACTIVE)
  emailVerifiedAt  DateTime?
  deletedAt        DateTime?
  createdAt        DateTime  @default(now())
  updatedAt        DateTime  @updatedAt

  addresses              Address[]
  cart                   Cart?
  orders                 Order[]
  reviews                Review[]
  wishlistItems          WishlistItem[]
  notifications          Notification[]
  refreshTokens          RefreshToken[]
  emailVerificationTokens EmailVerificationToken[]
  passwordResetTokens    PasswordResetToken[]
  auditLogs              AuditLog[]              @relation("AuditActor")
  inventoryMovements     InventoryMovement[]     @relation("InventoryActor")

  @@index([role, status])
  @@index([deletedAt])
  @@map("users")
}

model RefreshToken {
  id        String    @id @default(cuid())
  userId    String
  tokenHash String
  familyId  String
  expiresAt DateTime
  revokedAt DateTime?
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([familyId])
  @@index([tokenHash])
  @@map("refresh_tokens")
}

model EmailVerificationToken {
  id        String    @id @default(cuid())
  userId    String
  tokenHash String    @unique
  expiresAt DateTime
  usedAt    DateTime?
  createdAt DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("email_verification_tokens")
}

model PasswordResetToken {
  id        String    @id @default(cuid())
  userId    String
  tokenHash String    @unique
  expiresAt DateTime
  usedAt    DateTime?
  createdAt DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("password_reset_tokens")
}

// ─── Catalog ─────────────────────────────────────────────────────────────────

model Category {
  id          String    @id @default(cuid())
  name        String
  slug        String    @unique
  description String?
  parentId    String?
  position    Int       @default(0)
  deletedAt   DateTime?
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt

  parent   Category?  @relation("CategoryTree", fields: [parentId], references: [id])
  children Category[] @relation("CategoryTree")
  products Product[]

  @@index([parentId])
  @@index([deletedAt])
  @@map("categories")
}

model Product {
  id               String        @id @default(cuid())
  name             String
  slug             String        @unique
  description      String?
  status           ProductStatus @default(DRAFT)
  categoryId       String?
  seoTitle         String?
  seoDescription   String?
  deletedAt        DateTime?
  createdAt        DateTime      @default(now())
  updatedAt        DateTime      @updatedAt

  category      Category?       @relation(fields: [categoryId], references: [id], onDelete: SetNull)
  options       ProductOption[]
  variants      ProductVariant[]
  images        ProductImage[]
  reviews       Review[]
  wishlistItems WishlistItem[]
  orderItems    OrderItem[]

  @@index([status, deletedAt, createdAt])
  @@index([categoryId, status])
  @@index([name])
  @@map("products")
}

model ProductOption {
  id        String   @id @default(cuid())
  productId String
  name      String
  position  Int      @default(0)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  product Product             @relation(fields: [productId], references: [id], onDelete: Cascade)
  values  ProductOptionValue[]

  @@unique([productId, name])
  @@index([productId])
  @@map("product_options")
}

model ProductOptionValue {
  id        String   @id @default(cuid())
  optionId  String
  value     String
  position  Int      @default(0)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  option              ProductOption         @relation(fields: [optionId], references: [id], onDelete: Cascade)
  variantOptionValues VariantOptionValue[]

  @@unique([optionId, value])
  @@index([optionId])
  @@map("product_option_values")
}

model ProductVariant {
  id                String        @id @default(cuid())
  productId         String
  sku               String        @unique
  title             String?
  price             Decimal       @db.Decimal(12, 2)
  compareAtPrice    Decimal?      @db.Decimal(12, 2)
  onHandQuantity    Int           @default(0)
  reservedQuantity  Int           @default(0)
  lowStockThreshold Int           @default(5)
  isDefault         Boolean       @default(false)
  status            VariantStatus @default(ACTIVE)
  weightGrams       Int?
  createdAt         DateTime      @default(now())
  updatedAt         DateTime      @updatedAt

  product             Product              @relation(fields: [productId], references: [id], onDelete: Cascade)
  optionValues        VariantOptionValue[]
  images              ProductImage[]
  cartItems           CartItem[]
  orderItems          OrderItem[]
  inventoryMovements  InventoryMovement[]

  @@index([productId, status])
  @@index([sku])
  @@map("product_variants")
}

model VariantOptionValue {
  id            String @id @default(cuid())
  variantId     String
  optionValueId String

  variant     ProductVariant     @relation(fields: [variantId], references: [id], onDelete: Cascade)
  optionValue ProductOptionValue @relation(fields: [optionValueId], references: [id], onDelete: Cascade)

  @@unique([variantId, optionValueId])
  @@index([optionValueId])
  @@map("variant_option_values")
}

model ProductImage {
  id        String   @id @default(cuid())
  productId String
  variantId String?
  storageKey String
  url       String
  alt       String?
  position  Int      @default(0)
  width     Int?
  height    Int?
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  product Product         @relation(fields: [productId], references: [id], onDelete: Cascade)
  variant ProductVariant? @relation(fields: [variantId], references: [id], onDelete: SetNull)

  @@index([productId, position])
  @@index([variantId])
  @@map("product_images")
}

// ─── Inventory ───────────────────────────────────────────────────────────────

model InventoryMovement {
  id              String                @id @default(cuid())
  variantId       String
  type            InventoryMovementType
  quantityChange  Int
  onHandAfter     Int
  reservedAfter   Int
  orderId         String?
  actorUserId     String?
  reason          String?
  createdAt       DateTime              @default(now())

  variant ProductVariant @relation(fields: [variantId], references: [id], onDelete: Restrict)
  order   Order?         @relation(fields: [orderId], references: [id], onDelete: SetNull)
  actor   User?          @relation("InventoryActor", fields: [actorUserId], references: [id], onDelete: SetNull)

  @@index([variantId, createdAt])
  @@index([orderId])
  @@index([type, createdAt])
  @@map("inventory_movements")
}

// ─── Cart ────────────────────────────────────────────────────────────────────

model Cart {
  id        String   @id @default(cuid())
  userId    String   @unique
  couponId  String?
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  user   User       @relation(fields: [userId], references: [id], onDelete: Cascade)
  coupon Coupon?    @relation(fields: [couponId], references: [id], onDelete: SetNull)
  items  CartItem[]

  @@index([couponId])
  @@map("carts")
}

model CartItem {
  id                 String   @id @default(cuid())
  cartId             String
  variantId          String
  quantity           Int
  lastSeenUnitPrice  Decimal? @db.Decimal(12, 2)
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt

  cart    Cart           @relation(fields: [cartId], references: [id], onDelete: Cascade)
  variant ProductVariant @relation(fields: [variantId], references: [id], onDelete: Restrict)

  @@unique([cartId, variantId])
  @@index([variantId])
  @@map("cart_items")
}

// ─── Orders ──────────────────────────────────────────────────────────────────

model Order {
  id                    String      @id @default(cuid())
  orderNumber           String      @unique
  userId                String
  status                OrderStatus @default(PAYMENT_PENDING)
  currency              String
  subtotalAmount        Decimal     @db.Decimal(12, 2)
  discountAmount        Decimal     @default(0) @db.Decimal(12, 2)
  shippingAmount        Decimal     @default(0) @db.Decimal(12, 2)
  taxAmount             Decimal     @default(0) @db.Decimal(12, 2)
  totalAmount           Decimal     @db.Decimal(12, 2)
  taxRateSnapshot       Decimal?    @db.Decimal(5, 4)
  couponCodeSnapshot    String?
  couponDiscountSnapshot Decimal?   @db.Decimal(12, 2)
  shippingMethodId      String?
  shippingMethodNameSnapshot String?
  customerNote          String?
  paidAt                DateTime?
  cancelledAt           DateTime?
  shippedAt             DateTime?
  deliveredAt           DateTime?
  reservationExpiresAt  DateTime?
  createdAt             DateTime    @default(now())
  updatedAt             DateTime    @updatedAt

  user               User                @relation(fields: [userId], references: [id], onDelete: Restrict)
  shippingMethod     ShippingMethod?     @relation(fields: [shippingMethodId], references: [id], onDelete: SetNull)
  items              OrderItem[]
  addresses          OrderAddress[]
  payments           Payment[]
  statusHistory      OrderStatusHistory[]
  couponRedemptions  CouponRedemption[]
  inventoryMovements InventoryMovement[]
  refunds            Refund[]

  @@index([userId, createdAt])
  @@index([status, createdAt])
  @@index([orderNumber])
  @@index([reservationExpiresAt, status])
  @@map("orders")
}

model OrderItem {
  id                   String   @id @default(cuid())
  orderId              String
  productId            String?
  variantId            String?
  productNameSnapshot  String
  variantTitleSnapshot String?
  skuSnapshot          String
  unitPriceSnapshot    Decimal  @db.Decimal(12, 2)
  quantity             Int
  lineTotalSnapshot    Decimal  @db.Decimal(12, 2)
  attributesSnapshot   Json?
  createdAt            DateTime @default(now())
  updatedAt            DateTime @updatedAt

  order   Order           @relation(fields: [orderId], references: [id], onDelete: Cascade)
  product Product?        @relation(fields: [productId], references: [id], onDelete: SetNull)
  variant ProductVariant? @relation(fields: [variantId], references: [id], onDelete: SetNull)

  @@index([orderId])
  @@index([productId])
  @@index([variantId])
  @@map("order_items")
}

model OrderAddress {
  id         String           @id @default(cuid())
  orderId    String
  type       OrderAddressType
  fullName   String
  line1      String
  line2      String?
  city       String
  state      String?
  postalCode String
  country    String
  phone      String?
  createdAt  DateTime         @default(now())
  updatedAt  DateTime         @updatedAt

  order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)

  @@unique([orderId, type])
  @@map("order_addresses")
}

model OrderStatusHistory {
  id         String      @id @default(cuid())
  orderId    String
  fromStatus OrderStatus?
  toStatus   OrderStatus
  note       String?
  actorUserId String?
  createdAt  DateTime    @default(now())

  order Order @relation(fields: [orderId], references: [id], onDelete: Cascade)

  @@index([orderId, createdAt])
  @@map("order_status_history")
}

// ─── Payments ────────────────────────────────────────────────────────────────

model Payment {
  id                String        @id @default(cuid())
  orderId           String
  provider          String
  providerPaymentId String
  amount            Decimal       @db.Decimal(12, 2)
  currency          String
  status            PaymentStatus @default(PENDING)
  rawPayload        Json?
  createdAt         DateTime      @default(now())
  updatedAt         DateTime      @updatedAt

  order   Order    @relation(fields: [orderId], references: [id], onDelete: Restrict)
  refunds Refund[]

  @@unique([provider, providerPaymentId])
  @@index([orderId])
  @@index([status])
  @@map("payments")
}

model Refund {
  id               String   @id @default(cuid())
  paymentId        String
  orderId          String
  providerRefundId String?
  amount           Decimal  @db.Decimal(12, 2)
  currency         String
  reason           String?
  status           String
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt

  payment Payment @relation(fields: [paymentId], references: [id], onDelete: Restrict)
  order   Order   @relation(fields: [orderId], references: [id], onDelete: Restrict)

  @@index([paymentId])
  @@index([orderId])
  @@map("refunds")
}

model ProcessedWebhookEvent {
  id              String   @id @default(cuid())
  provider        String
  providerEventId String
  eventType       String
  processedAt     DateTime @default(now())
  payloadHash     String?

  @@unique([provider, providerEventId])
  @@index([provider, eventType])
  @@map("processed_webhook_events")
}

// ─── Addresses (customer profile) ────────────────────────────────────────────

model Address {
  id         String    @id @default(cuid())
  userId     String
  label      String?
  fullName   String
  line1      String
  line2      String?
  city       String
  state      String?
  postalCode String
  country    String
  phone      String?
  isDefault  Boolean   @default(false)
  deletedAt  DateTime?
  createdAt  DateTime  @default(now())
  updatedAt  DateTime  @updatedAt

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, deletedAt])
  @@map("addresses")
}

// ─── Coupons ─────────────────────────────────────────────────────────────────

model Coupon {
  id              String     @id @default(cuid())
  code            String     @unique
  type            CouponType
  value           Decimal    @db.Decimal(12, 2)
  minSubtotal     Decimal?   @db.Decimal(12, 2)
  maxRedemptions  Int?
  perUserLimit    Int?       @default(1)
  startsAt        DateTime?
  endsAt          DateTime?
  isActive        Boolean    @default(true)
  deletedAt       DateTime?
  createdAt       DateTime   @default(now())
  updatedAt       DateTime   @updatedAt

  carts       Cart[]
  redemptions CouponRedemption[]

  @@index([isActive, deletedAt])
  @@map("coupons")
}

model CouponRedemption {
  id        String   @id @default(cuid())
  couponId  String
  orderId   String   @unique
  userId    String
  amount    Decimal  @db.Decimal(12, 2)
  createdAt DateTime @default(now())

  coupon Coupon @relation(fields: [couponId], references: [id], onDelete: Restrict)
  order  Order  @relation(fields: [orderId], references: [id], onDelete: Restrict)

  @@index([couponId, userId])
  @@map("coupon_redemptions")
}

// ─── Reviews / Wishlist ──────────────────────────────────────────────────────

model Review {
  id         String       @id @default(cuid())
  userId     String
  productId  String
  orderId    String?
  rating     Int
  title      String?
  body       String?
  status     ReviewStatus @default(PENDING)
  createdAt  DateTime     @default(now())
  updatedAt  DateTime     @updatedAt

  user    User    @relation(fields: [userId], references: [id], onDelete: Cascade)
  product Product @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@unique([userId, productId])
  @@index([productId, status])
  @@index([status, createdAt])
  @@map("reviews")
}

model WishlistItem {
  id        String   @id @default(cuid())
  userId    String
  productId String
  createdAt DateTime @default(now())

  user    User    @relation(fields: [userId], references: [id], onDelete: Cascade)
  product Product @relation(fields: [productId], references: [id], onDelete: Cascade)

  @@unique([userId, productId])
  @@index([userId])
  @@map("wishlist_items")
}

// ─── Shipping ────────────────────────────────────────────────────────────────

model ShippingMethod {
  id           String    @id @default(cuid())
  name         String
  description  String?
  price        Decimal   @db.Decimal(12, 2)
  estimatedDaysMin Int?
  estimatedDaysMax Int?
  isActive     Boolean   @default(true)
  position     Int       @default(0)
  deletedAt    DateTime?
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt

  orders Order[]

  @@index([isActive, deletedAt])
  @@map("shipping_methods")
}

// ─── Notifications / Ops ─────────────────────────────────────────────────────

model Notification {
  id        String              @id @default(cuid())
  userId    String
  channel   NotificationChannel
  type      String
  title     String
  body      String?
  payload   Json?
  status    NotificationStatus  @default(PENDING)
  readAt    DateTime?
  sentAt    DateTime?
  createdAt DateTime            @default(now())
  updatedAt DateTime            @updatedAt

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, status, createdAt])
  @@map("notifications")
}

model AuditLog {
  id         String   @id @default(cuid())
  actorUserId String?
  action     String
  entityType String
  entityId   String?
  metadata   Json?
  ipAddress  String?
  userAgent  String?
  createdAt  DateTime @default(now())

  actor User? @relation("AuditActor", fields: [actorUserId], references: [id], onDelete: SetNull)

  @@index([actorUserId, createdAt])
  @@index([entityType, entityId])
  @@index([createdAt])
  @@map("audit_logs")
}

model IdempotencyKey {
  id           String   @id @default(cuid())
  key          String
  userId       String
  method       String
  path         String
  requestHash  String
  responseCode Int?
  responseBody Json?
  lockedAt     DateTime?
  createdAt    DateTime @default(now())
  expiresAt    DateTime

  @@unique([key, userId, method, path])
  @@index([expiresAt])
  @@map("idempotency_keys")
}
```

After creating the schema:

1. Enable `pg_trgm` via a Prisma migration (and/or raw SQL in the first migration).
2. Add GIN trigram indexes on `products.name`, `products.slug`, and `products.description` for search (custom SQL migration is fine).
3. Use `prisma migrate` for all schema changes — never `db push` for production paths.

### Consistency rules (encode in services)

- Available stock = `onHandQuantity - reservedQuantity`. Never decrement outside a transaction.
- Reserve with a conditional update:
  `UPDATE ... SET "reservedQuantity" = "reservedQuantity" + n WHERE id = $id AND ("onHandQuantity" - "reservedQuantity") >= n`
  Zero rows updated = sold out.
- Checkout creates `PAYMENT_PENDING`, snapshots line items + addresses + prices, reserves stock, records `InventoryMovement` of type `RESERVE`.
- Stripe webhook (signature-verified) is the source of truth for payment success. Convert reservation → sale (`SALE` movement: decrease `onHandQuantity` and `reservedQuantity` by qty). Never trust the frontend.
- Unpaid reservations expire via BullMQ (`PAYMENT_RESERVATION_TTL_MINUTES`); status → `CANCELLED`, stock released (`RELEASE` movement).
- Order items store name/SKU/price/qty/attributes even if the product is later archived (`productId`/`variantId` nullable FKs with `onDelete: SetNull`).
- One cart per user (`Cart.userId` unique). Cart item unique on `(cartId, variantId)`.
- Refresh tokens stored as hashes; rotation by `familyId`; reuse of a revoked/rotated token **revokes the whole family**.
- Idempotency keys required on `POST /orders` and payment initiation; webhook events unique on `(provider, providerEventId)`.
- **Never trust client-submitted prices or totals.** Always recompute from current variant prices, coupon rules, and shipping method.
- Every product create path must create **at least one** `ProductVariant` with `isDefault = true`.

## 6. Authentication & authorization

Implement:

- Email/password registration and login (normalize email to lowercase)
- Argon2 password hashing
- Short-lived JWT access tokens
- Secure refresh-token rotation (hash at rest, family revocation on reuse)
- Logout / token revocation
- Password reset flow (hashed one-time tokens, expiry)
- Email verification (hashed tokens; queue email via BullMQ)
- RBAC: `CUSTOMER` and `ADMIN`
- Route guards + ownership checks for customer resources
- Brute-force protection (Redis-backed throttling / lockout on login)
- Disabled users cannot authenticate

Do not store plaintext passwords or sensitive auth secrets.

## 7. API design

Base path: `/api/v1`

### Response envelope

Success:

```json
{
  "data": {},
  "meta": {
    "requestId": "req_...",
    "cursor": "optional",
    "hasMore": false
  }
}
```

Error:

```json
{
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message": "Human-readable message",
    "details": []
  },
  "meta": { "requestId": "req_..." }
}
```

- Use cursor-based pagination for catalog, customer orders, and large admin lists.
- Offset pagination allowed for admin tables that need page numbers (hard max page size, e.g. 100).
- Never expose stack traces, DB errors, secrets, tokens, or sensitive PII in API responses.
- Document everything in Swagger.

### Authz matrix

| Area | Public | Customer (own) | Admin |
|---|---|---|---|
| Auth register/login/refresh/etc. | Yes (throttled) | — | — |
| `GET /auth/me` | — | Yes | Yes |
| Catalog browse / product detail / public reviews | Yes | Yes | Yes |
| Cart / checkout / orders / payments (customer) | — | Own only | — |
| Wishlist / notifications / profile / addresses | — | Own only | — |
| Create review | — | Own + delivered purchase | — |
| Admin CRUD / inventory / refunds / customers / coupons / stats / audit | — | — | Yes (audited) |
| Stripe webhook | Signature-verified (no JWT) | — | — |
| Health live | Yes | Yes | Yes |
| Health ready | Internal / unrestricted for probes | — | — |

### Complete route list

#### Auth (public, throttled)

| Method | Path | Auth | Notes / status |
|---|---|---|---|
| POST | `/auth/register` | Public | 201 |
| POST | `/auth/login` | Public | 200; throttle |
| POST | `/auth/refresh` | Public (refresh cookie/body) | 200; rotate |
| POST | `/auth/logout` | Authenticated or refresh | 204 |
| POST | `/auth/forgot-password` | Public | 202 (always generic) |
| POST | `/auth/reset-password` | Public | 200 |
| POST | `/auth/verify-email` | Public | 200 |
| POST | `/auth/resend-verification` | Public / auth | 202 |
| GET | `/auth/me` | JWT | 200 |

#### Users / addresses (self)

| Method | Path | Auth | Status |
|---|---|---|---|
| GET | `/users/me` | JWT | 200 |
| PATCH | `/users/me` | JWT | 200 |
| GET | `/users/me/addresses` | JWT | 200 |
| POST | `/users/me/addresses` | JWT | 201 |
| PATCH | `/users/me/addresses/:id` | JWT (owner) | 200 |
| DELETE | `/users/me/addresses/:id` | JWT (owner) | 204 (soft) |
| POST | `/users/me/addresses/:id/default` | JWT (owner) | 200 |

#### Catalog (public)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/categories` | Public | Tree or flat list |
| GET | `/categories/:slug` | Public | 200 / 404 |
| GET | `/products` | Public | `q`, `category`, `minPrice`, `maxPrice`, `inStock`, `sort`, cursor |
| GET | `/products/:slug` | Public | Product + variants + images |
| GET | `/products/:slug/reviews` | Public | Approved only; cursor |

#### Cart (customer)

| Method | Path | Auth | Status |
|---|---|---|---|
| GET | `/cart` | JWT | Recalculate server-side |
| POST | `/cart/items` | JWT | Body: `variantId`, `quantity` |
| PATCH | `/cart/items/:itemId` | JWT | Update quantity |
| DELETE | `/cart/items/:itemId` | JWT | 204 |
| DELETE | `/cart` | JWT | Clear |
| POST | `/cart/coupon` | JWT | Apply code |
| DELETE | `/cart/coupon` | JWT | Remove |

#### Checkout / orders / payments (customer)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/shipping/methods` | JWT | Active methods |
| POST | `/checkout/preview` | JWT | Shipping + addresses + coupon; no stock mutation |
| POST | `/orders` | JWT | **Requires `Idempotency-Key` header**; creates `PAYMENT_PENDING`, reserves stock |
| GET | `/orders` | JWT | Own orders; cursor |
| GET | `/orders/:id` | JWT | Own only |
| POST | `/orders/:id/cancel` | JWT | Only `PAYMENT_PENDING`; release stock |
| POST | `/orders/:id/payments` | JWT | **Idempotency-Key**; create PaymentIntent via provider |
| GET | `/payments/:id` | JWT | Own order’s payment |

#### Webhooks

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/webhooks/payments/stripe` | Stripe signature | Raw body; idempotent |

#### Reviews / wishlist / notifications

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/products/:slug/reviews` | JWT | Delivered purchase required |
| PATCH | `/reviews/:id` | JWT | Owner |
| DELETE | `/reviews/:id` | JWT | Owner |
| GET | `/wishlist` | JWT | |
| POST | `/wishlist/items` | JWT | `{ productId }` |
| DELETE | `/wishlist/items/:productId` | JWT | |
| GET | `/notifications` | JWT | |
| PATCH | `/notifications/:id/read` | JWT | |
| POST | `/notifications/read-all` | JWT | |

#### Admin (`Role.ADMIN`, write audit logs)

| Method | Path | Notes |
|---|---|---|
| CRUD | `/admin/products`, `/admin/products/:id` | Creating product must create default variant |
| CRUD | `/admin/products/:id/variants` | |
| CRUD | `/admin/products/:id/images` | |
| POST | `/admin/uploads/product-images` | Presigned URL response |
| CRUD | `/admin/categories` | |
| POST | `/admin/inventory/:variantId/adjust` | ADJUSTMENT/RESTOCK with reason |
| GET | `/admin/inventory/low-stock` | |
| GET/PATCH | `/admin/orders`, `/admin/orders/:id`, status transitions | |
| POST | `/admin/orders/:id/refunds` | Via payment provider |
| GET/PATCH | `/admin/customers`, disable | |
| CRUD | `/admin/coupons` | |
| PATCH | `/admin/reviews/:id` | Moderate status |
| CRUD | `/admin/shipping-methods` | |
| GET | `/admin/stats` | Basic dashboard |
| GET | `/admin/audit-logs` | Cursor/offset |

#### Platform

| Method | Path | Notes |
|---|---|---|
| GET | `/health/live` | Process up |
| GET | `/health/ready` | Postgres + Redis + queue |
| GET | `/api/docs` | Swagger UI |

## 8. Critical algorithms

### 8.1 Inventory reservation (order create)

Inside a single Prisma interactive transaction:

1. Load cart items with variants (active product + active variant).
2. Recompute unit prices and line totals from DB (ignore client prices).
3. Validate coupon (active, window, min subtotal, usage limits).
4. Validate shipping method; snapshot name + price.
5. For each line, run conditional reserve update; if any fails → abort with `INSUFFICIENT_STOCK`.
6. Insert `InventoryMovement` (`RESERVE`) with after-quantities.
7. Create `Order`, `OrderItem` snapshots, `OrderAddress` (SHIPPING + BILLING), `OrderStatusHistory`, optional `CouponRedemption`.
8. Set `reservationExpiresAt = now + PAYMENT_RESERVATION_TTL_MINUTES`.
9. Clear cart items (or leave until paid — prefer clear after successful order create).
10. Return order; enqueue reservation-expiry delayed job.

### 8.2 Payment initiation

1. Require `Idempotency-Key`.
2. Load order owned by user; status must be `PAYMENT_PENDING`.
3. Call `PaymentProvider.createPayment({ amount, currency, orderId, metadata })`.
4. Upsert `Payment` with provider id; status `PENDING` / `REQUIRES_ACTION`.
5. Return client secret / redirect data from provider — never mark paid here.

### 8.3 Webhook (Stripe)

1. Verify signature with raw body.
2. Insert `ProcessedWebhookEvent` unique `(provider, providerEventId)`; on unique violation → return 200 (already processed).
3. On payment success: transaction that:
   - Marks payment `SUCCEEDED`
   - Sets order `PAID`, `paidAt`
   - For each reserved line: `SALE` movement (`onHandQuantity -= qty`, `reservedQuantity -= qty`)
   - Append status history
4. Enqueue order confirmation email / in-app notification.
5. On payment failure: mark payment `FAILED`; do **not** auto-cancel unless product rule says so (prefer expiry worker).

### 8.4 Reservation expiry worker

1. Find orders `PAYMENT_PENDING` where `reservationExpiresAt < now`.
2. Transaction: release reserved qty (`RELEASE`), set `CANCELLED`, history note `reservation_expired`.
3. Idempotent if already cancelled.

### 8.5 Idempotency keys

For mutating endpoints that require them:

1. Hash request body.
2. If existing key for `(key, userId, method, path)` with same hash and stored response → return stored response.
3. If same key, different hash → `409 IDEMPOTENCY_KEY_REUSE_MISMATCH`.
4. If in-flight lock → `409` or wait briefly then retry read.
5. Store final status + body with TTL.

## 9. Security checklist

- DTO validation + whitelist + reject unexpected fields
- Rate limiting (global + stricter on auth)
- CORS allowlist from env
- Secure HTTP headers (Helmet)
- SQL injection protection via Prisma parameterized queries
- Authorization on every protected resource + ownership checks
- Secure file upload validation (MIME, size, extension) for presign constraints
- Request size limits
- Sensitive-data redaction in logs (passwords, tokens, payment secrets)
- Secure error responses (no internals)

## 10. Performance & jobs

**Redis cache** (explicit invalidation; do not cache everything):

- Active categories
- Popular / featured product listings (if implemented)
- Shipping methods
- Hot product-by-slug reads (invalidate on admin update)

**BullMQ jobs:**

- Emails (verification, reset, order confirmation)
- In-app notifications
- Image post-processing (optional)
- Order reservation expiry
- Idempotency key cleanup
- Other non-critical background work

API requests must not wait on non-critical async work.

## 11. Observability

- Structured JSON logs with `requestId`
- Health live + ready (Postgres, Redis, BullMQ)
- Error logging without secrets
- Business-event logs: order created, paid, cancelled, refunded, inventory adjust

## 12. Testing requirements

Write unit, integration, and e2e tests. Prioritize behavior over coverage vanity:

- Authentication (register, login, refresh rotation, reuse detection)
- Authorization / admin vs customer
- Product listing filters, sorting, search, pagination
- Cart price recalculation (never trusts client)
- Inventory concurrency (parallel checkouts on last unit — only one succeeds)
- Order creation transaction + snapshots
- Payment verification + webhook idempotency (duplicate delivery)
- Admin permission denials

Do not claim a module complete without running its tests.

## 13. Code quality

Configure ESLint, Prettier, strict TypeScript, consistent naming, import organization.

Avoid:

- `any` unless genuinely necessary
- Massive services / controllers
- Circular dependencies
- God modules
- Unnecessary repository interfaces “for purity”
- Business logic inside controllers or raw Prisma call sites without a service
- Hardcoded configuration
- Silent error swallowing

## 14. Deployment

- Dockerfile for API/worker
- `docker-compose.yml` for local: api, worker, postgres, redis, minio
- Env validation at boot
- Migrations on deploy (`prisma migrate deploy`)
- Graceful shutdown
- Horizontally scalable stateless API

## 15. Implementation process

### Before writing application code

1. Inspect the repository.
2. `git init` in `/Users/jayden/e-commerce` if not already a dedicated repo.
3. Scaffold NestJS + Prisma + Docker Compose + `.env.example`.
4. Apply the Prisma schema above via migration.
5. Briefly note any ambiguity; do not reopen locked decisions.

### Then implement incrementally (suggested order)

1. Config, logging, health, common envelope/filters
2. Database module + migrations
3. Auth + users + addresses
4. Categories + products + variants + images + search
5. Inventory service + movements
6. Cart + coupons (apply/validate)
7. Shipping methods
8. Orders + checkout preview + reservation
9. Payments port + Stripe + webhooks + idempotency
10. Reservation expiry jobs + notifications/emails
11. Reviews + wishlist
12. Admin module + audit logs + stats
13. Storage presign
14. Hardening (throttle, helmet, CORS) + Swagger polish
15. Tests for critical paths; verify end-to-end with Docker Compose

For every major module:

1. Data model (already defined — follow it)
2. Business rules
3. API contracts
4. Service
5. Controllers/DTOs
6. Validation + authorization
7. Tests
8. Verify

When finished, the backend should be a credible foundation for a serious single-vendor e-commerce business — not a tutorial CRUD app.

## 16. Environment variables (minimum)

Document all of these in `.env.example`:

```text
NODE_ENV=
PORT=3000
API_PREFIX=api/v1
DATABASE_URL=
REDIS_URL=
JWT_ACCESS_SECRET=
JWT_ACCESS_TTL=15m
JWT_REFRESH_SECRET=
JWT_REFRESH_TTL=7d
PASSWORD_RESET_TTL_MINUTES=30
EMAIL_VERIFY_TTL_HOURS=24
PAYMENT_RESERVATION_TTL_MINUTES=30
STORE_CURRENCY=GBP
DEFAULT_TAX_RATE=0.2000
CORS_ORIGINS=
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
S3_ENDPOINT=
S3_REGION=
S3_BUCKET=
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_PUBLIC_URL=
THROTTLE_TTL_MS=60000
THROTTLE_LIMIT=100
LOG_LEVEL=info
```

---

**End of master prompt.** Implement exactly against this specification.
