-- CreateTable
CREATE TABLE "store_currencies" (
    "id" TEXT NOT NULL,
    "code" VARCHAR(3) NOT NULL,
    "name" TEXT,
    "rateFromBase" DECIMAL(18,6) NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_currencies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "store_currencies_code_key" ON "store_currencies"("code");

-- CreateIndex
CREATE INDEX "store_currencies_isEnabled_code_idx" ON "store_currencies"("isEnabled", "code");
