-- Close older duplicate active conversations, keeping the most recent per AWB
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY awb ORDER BY "createdAt" DESC, id DESC) AS rn
  FROM "Conversation"
  WHERE state NOT IN ('CLOSED', 'DONE', 'OPTED_OUT')
)
UPDATE "Conversation"
SET state = 'CLOSED'
WHERE id IN (SELECT id FROM ranked WHERE rn > 1);

-- Enforce at most one active conversation per shipment
CREATE UNIQUE INDEX "Conversation_awb_active_key"
ON "Conversation" ("awb")
WHERE "state" NOT IN ('CLOSED', 'DONE', 'OPTED_OUT');
