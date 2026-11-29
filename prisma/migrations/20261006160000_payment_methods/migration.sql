-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('PAYMENT_ON_DELIVERY', 'PAYSTACK', 'INVOICE');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN "paymentMethod" "PaymentMethod" NOT NULL DEFAULT 'PAYSTACK';

-- CreateTable
CREATE TABLE "payment_instructions" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "bankName" TEXT NOT NULL DEFAULT '',
    "accountName" TEXT NOT NULL DEFAULT '',
    "accountNumber" TEXT NOT NULL DEFAULT '',
    "bankCode" TEXT,
    "mobileMoneyProvider" TEXT,
    "mobileMoneyNumber" TEXT,
    "mobileMoneyName" TEXT,
    "instructions" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_instructions_pkey" PRIMARY KEY ("id")
);

-- Seed default row
INSERT INTO "payment_instructions" ("id", "bankName", "accountName", "accountNumber", "updatedAt")
VALUES ('default', '', '', '', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
