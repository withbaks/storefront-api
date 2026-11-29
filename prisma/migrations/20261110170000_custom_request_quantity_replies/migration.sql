-- AlterTable
ALTER TABLE "custom_requests" ADD COLUMN "quantity" INTEGER;

-- CreateTable
CREATE TABLE "custom_request_replies" (
    "id" TEXT NOT NULL,
    "customRequestId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "sentByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "custom_request_replies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "custom_request_replies_customRequestId_createdAt_idx" ON "custom_request_replies"("customRequestId", "createdAt");

-- AddForeignKey
ALTER TABLE "custom_request_replies" ADD CONSTRAINT "custom_request_replies_customRequestId_fkey" FOREIGN KEY ("customRequestId") REFERENCES "custom_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_request_replies" ADD CONSTRAINT "custom_request_replies_sentByUserId_fkey" FOREIGN KEY ("sentByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
