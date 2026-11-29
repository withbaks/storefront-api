-- Refresh token uniqueness + session metadata
DROP INDEX IF EXISTS "refresh_tokens_tokenHash_idx";
CREATE UNIQUE INDEX "refresh_tokens_tokenHash_key" ON "refresh_tokens"("tokenHash");
CREATE INDEX "refresh_tokens_expiresAt_idx" ON "refresh_tokens"("expiresAt");
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "userAgent" TEXT;
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "ipAddress" TEXT;

-- Email change tokens
CREATE TABLE IF NOT EXISTS "email_change_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "newEmail" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_change_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "email_change_tokens_tokenHash_key" ON "email_change_tokens"("tokenHash");
CREATE INDEX IF NOT EXISTS "email_change_tokens_userId_idx" ON "email_change_tokens"("userId");
ALTER TABLE "email_change_tokens" DROP CONSTRAINT IF EXISTS "email_change_tokens_userId_fkey";
ALTER TABLE "email_change_tokens" ADD CONSTRAINT "email_change_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Applied coupon on order (redeem-on-paid)
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "appliedCouponId" TEXT;
CREATE INDEX IF NOT EXISTS "orders_appliedCouponId_idx" ON "orders"("appliedCouponId");
ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "orders_appliedCouponId_fkey";
ALTER TABLE "orders" ADD CONSTRAINT "orders_appliedCouponId_fkey" FOREIGN KEY ("appliedCouponId") REFERENCES "coupons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Shipments
CREATE TABLE IF NOT EXISTS "shipments" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "carrier" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "trackingUrl" TEXT,
    "shippedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "shipments_orderId_idx" ON "shipments"("orderId");
CREATE INDEX IF NOT EXISTS "shipments_trackingNumber_idx" ON "shipments"("trackingNumber");
ALTER TABLE "shipments" DROP CONSTRAINT IF EXISTS "shipments_orderId_fkey";
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
