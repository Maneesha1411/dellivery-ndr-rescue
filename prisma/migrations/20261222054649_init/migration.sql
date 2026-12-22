-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('NEW', 'IN_CONVERSATION', 'RESOLVED', 'HANDED_TO_OPS', 'RTO', 'OPTED_OUT');

-- CreateEnum
CREATE TYPE "ConversationMode" AS ENUM ('AGENT', 'HUMAN');

-- CreateEnum
CREATE TYPE "MessageDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "MessageAuthor" AS ENUM ('CUSTOMER', 'AGENT', 'OPS');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "Shipment" (
    "awb" TEXT NOT NULL,
    "ndrId" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "paymentMode" TEXT NOT NULL,
    "codAmount" INTEGER NOT NULL,
    "city" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "attemptedAt" TIMESTAMP(3) NOT NULL,
    "customerName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "addressLine1" TEXT NOT NULL,
    "preferredLanguage" TEXT,
    "status" "ShipmentStatus" NOT NULL DEFAULT 'NEW',
    "tmsKeyRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Shipment_pkey" PRIMARY KEY ("awb")
);

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "awb" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "language" TEXT,
    "slots" JSONB NOT NULL DEFAULT '{}',
    "mode" "ConversationMode" NOT NULL DEFAULT 'AGENT',
    "reminderSentAt" TIMESTAMP(3),
    "lastCustomerAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "outcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "direction" "MessageDirection" NOT NULL,
    "author" "MessageAuthor" NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxAction" (
    "id" TEXT NOT NULL,
    "awb" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutboxAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimelineEvent" (
    "id" TEXT NOT NULL,
    "awb" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TimelineEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OptOut" (
    "phoneHash" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OptOut_pkey" PRIMARY KEY ("phoneHash")
);

-- CreateTable
CREATE TABLE "LlmCall" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "costInr" DECIMAL(10,6) NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LlmCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TmsKey" (
    "id" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "encryptedKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TmsKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntakeCursor" (
    "id" TEXT NOT NULL,
    "lastPage" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntakeCursor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limit_buckets" (
    "key_hash" TEXT NOT NULL,
    "tokens" DOUBLE PRECISION NOT NULL,
    "last_refill_at" TIMESTAMP(3) NOT NULL,
    "blocked_until" TIMESTAMP(3),

    CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("key_hash")
);

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_ndrId_key" ON "Shipment"("ndrId");

-- CreateIndex
CREATE INDEX "Shipment_phoneHash_idx" ON "Shipment"("phoneHash");

-- CreateIndex
CREATE INDEX "Shipment_status_idx" ON "Shipment"("status");

-- CreateIndex
CREATE INDEX "Shipment_brand_idx" ON "Shipment"("brand");

-- CreateIndex
CREATE INDEX "Conversation_awb_idx" ON "Conversation"("awb");

-- CreateIndex
CREATE INDEX "Conversation_mode_resolvedAt_idx" ON "Conversation"("mode", "resolvedAt");

-- CreateIndex
CREATE INDEX "Message_conversationId_createdAt_idx" ON "Message"("conversationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxAction_idempotencyKey_key" ON "OutboxAction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "OutboxAction_status_createdAt_idx" ON "OutboxAction"("status", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxAction_awb_action_idx" ON "OutboxAction"("awb", "action");

-- CreateIndex
CREATE INDEX "TimelineEvent_awb_at_idx" ON "TimelineEvent"("awb", "at");

-- CreateIndex
CREATE INDEX "LlmCall_conversationId_createdAt_idx" ON "LlmCall"("conversationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TmsKey_keyHash_key" ON "TmsKey"("keyHash");

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_awb_fkey" FOREIGN KEY ("awb") REFERENCES "Shipment"("awb") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxAction" ADD CONSTRAINT "OutboxAction_awb_fkey" FOREIGN KEY ("awb") REFERENCES "Shipment"("awb") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimelineEvent" ADD CONSTRAINT "TimelineEvent_awb_fkey" FOREIGN KEY ("awb") REFERENCES "Shipment"("awb") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Partial unique index: at most one reattempt or rto action per shipment
CREATE UNIQUE INDEX "OutboxAction_awb_action_reattempt_rto_key"
ON "OutboxAction" ("awb", "action")
WHERE "action" IN ('reattempt', 'rto');
