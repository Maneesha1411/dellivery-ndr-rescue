-- AlterTable
ALTER TABLE "Conversation"
ADD COLUMN "openedAt" TIMESTAMP(3),
ADD COLUMN "closeReason" TEXT;

-- Backfill openedAt from the first outbound message for existing OPENED (and active) conversations
UPDATE "Conversation" AS c
SET "openedAt" = m."firstOutAt"
FROM (
  SELECT "conversationId", MIN("createdAt") AS "firstOutAt"
  FROM "Message"
  WHERE "direction" = 'OUT'
  GROUP BY "conversationId"
) AS m
WHERE m."conversationId" = c."id"
  AND c."openedAt" IS NULL
  AND c."state" IN ('OPENED', 'COLLECTING', 'CONFIRMING');
