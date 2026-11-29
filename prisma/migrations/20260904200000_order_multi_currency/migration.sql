-- AlterTable
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "baseCurrency" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "exchangeRateSnapshot" DECIMAL(18,8) NOT NULL DEFAULT 1;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "baseSubtotalAmount" DECIMAL(12,2);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "baseDiscountAmount" DECIMAL(12,2);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "baseShippingAmount" DECIMAL(12,2);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "baseTaxAmount" DECIMAL(12,2);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "baseTotalAmount" DECIMAL(12,2);

-- Backfill existing rows: treat prior currency as both base and payment currency
UPDATE "orders"
SET
  "baseCurrency" = COALESCE("baseCurrency", "currency"),
  "exchangeRateSnapshot" = COALESCE("exchangeRateSnapshot", 1),
  "baseSubtotalAmount" = COALESCE("baseSubtotalAmount", "subtotalAmount"),
  "baseDiscountAmount" = COALESCE("baseDiscountAmount", "discountAmount"),
  "baseShippingAmount" = COALESCE("baseShippingAmount", "shippingAmount"),
  "baseTaxAmount" = COALESCE("baseTaxAmount", "taxAmount"),
  "baseTotalAmount" = COALESCE("baseTotalAmount", "totalAmount")
WHERE "baseCurrency" IS NULL;

ALTER TABLE "orders" ALTER COLUMN "baseCurrency" SET NOT NULL;
