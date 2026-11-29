-- CreateEnum
CREATE TYPE "CustomRequestStatus" AS ENUM ('NEW', 'IN_REVIEW', 'CONTACTED', 'CLOSED', 'SPAM');

-- CreateTable
CREATE TABLE "custom_requests" (
    "id" TEXT NOT NULL,
    "productId" TEXT,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "description" TEXT,
    "status" "CustomRequestStatus" NOT NULL DEFAULT 'NEW',
    "adminNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_request_images" (
    "id" TEXT NOT NULL,
    "customRequestId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "custom_request_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "custom_requests_status_createdAt_idx" ON "custom_requests"("status", "createdAt");

-- CreateIndex
CREATE INDEX "custom_requests_productId_createdAt_idx" ON "custom_requests"("productId", "createdAt");

-- CreateIndex
CREATE INDEX "custom_requests_email_createdAt_idx" ON "custom_requests"("email", "createdAt");

-- CreateIndex
CREATE INDEX "custom_request_images_customRequestId_position_idx" ON "custom_request_images"("customRequestId", "position");

-- AddForeignKey
ALTER TABLE "custom_requests" ADD CONSTRAINT "custom_requests_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_requests" ADD CONSTRAINT "custom_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_request_images" ADD CONSTRAINT "custom_request_images_customRequestId_fkey" FOREIGN KEY ("customRequestId") REFERENCES "custom_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
