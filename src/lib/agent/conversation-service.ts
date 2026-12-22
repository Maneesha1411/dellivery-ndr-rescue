import type { PrismaClient } from "@/generated/prisma/client";
import { upsertEncryptedTmsKey, resolveTmsKeyForShipment } from "@/lib/db/tms-keys";
import { hashPhone } from "@/lib/intake";
import { createTmsClient } from "@/lib/tms/client";
import { PostgresTmsRateLimiter } from "@/lib/tms/rate-limiter";
import { handleTurn } from "./handle-turn";
import {
  openingLanguage,
  resolveReplyLanguage,
  type Language,
} from "./language";
import type { PolicySlots, PolicyState } from "./policy";
import { getOpeningTemplateKey, renderTemplate } from "./templates";
import { understand } from "./understand";

function getTmsBaseUrl(): string {
  return (
    process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
  ).trim();
}

export async function startConversationForAwb(params: {
  prisma: PrismaClient;
  awb: string;
  tmsApiKey: string;
}): Promise<{
  conversation_id: string;
  messages: Array<{ text: string }>;
}> {
  const { prisma, awb, tmsApiKey } = params;
  const trimmedKey = tmsApiKey.trim();
  const tmsKey = await upsertEncryptedTmsKey(prisma, trimmedKey);

  const tmsClient = createTmsClient({
    baseUrl: getTmsBaseUrl(),
    apiKey: trimmedKey,
    rateLimiter: new PostgresTmsRateLimiter(prisma),
  });

  const [ndr, tmsShipment] = await Promise.all([
    tmsClient.getNdrByAwb(awb),
    tmsClient.getShipment(awb),
  ]);

  if (!ndr) {
    throw new Error(`NDR not found for AWB ${awb}`);
  }

  const phoneHash = hashPhone(ndr.customer.phone);
  const optOutRecord = await prisma.optOut.findUnique({
    where: { phoneHash },
    select: { phoneHash: true },
  });

  const isOptedOut = Boolean(optOutRecord || tmsShipment.opted_out);
  const lang = openingLanguage({
    preferredLanguage: ndr.customer.preferred_language,
    city: ndr.address.city,
  });

  const shipmentFields = {
    ndrId: ndr.ndr_id,
    brand: ndr.brand,
    reasonCode: ndr.reason_code,
    paymentMode: ndr.payment_mode,
    codAmount: ndr.cod_amount,
    city: ndr.address.city,
    pincode: ndr.address.pincode,
    attemptNo: ndr.attempt_no,
    attemptedAt: new Date(ndr.attempted_at),
    customerName: ndr.customer.name,
    phone: ndr.customer.phone,
    phoneHash,
    addressLine1: ndr.address.line1,
    preferredLanguage: ndr.customer.preferred_language,
    tmsKeyRef: tmsKey.id,
  };

  await prisma.shipment.upsert({
    where: { awb: ndr.awb },
    create: {
      awb: ndr.awb,
      ...shipmentFields,
      status: isOptedOut ? "OPTED_OUT" : "IN_CONVERSATION",
    },
    update: {
      ...shipmentFields,
      ...(isOptedOut ? { status: "OPTED_OUT" } : {}),
    },
  });

  if (isOptedOut) {
    const conv = await prisma.conversation.create({
      data: {
        awb: ndr.awb,
        state: "OPTED_OUT",
        language: lang,
        mode: "AGENT",
      },
      select: { id: true },
    });
    return { conversation_id: conv.id, messages: [] };
  }

  const openingText = renderTemplate(
    getOpeningTemplateKey(ndr.reason_code),
    lang,
    { brand: ndr.brand },
  );

  const conv = await prisma.$transaction(async (tx) => {
    const createdConv = await tx.conversation.create({
      data: {
        awb: ndr.awb,
        state: "OPENED",
        language: lang,
        mode: "AGENT",
      },
      select: { id: true },
    });

    await tx.message.create({
      data: {
        conversationId: createdConv.id,
        direction: "OUT",
        author: "AGENT",
        text: openingText,
      },
    });

    await tx.timelineEvent.create({
      data: {
        awb: ndr.awb,
        type: "NDR_RECEIVED",
        data: {
          ndrId: ndr.ndr_id,
          reasonCode: ndr.reason_code,
          attemptNo: ndr.attempt_no,
        },
      },
    });

    return createdConv;
  });

  return {
    conversation_id: conv.id,
    messages: [{ text: openingText }],
  };
}

export async function processCustomerMessage(params: {
  prisma: PrismaClient;
  conversationId: string;
  text: string;
  now?: Date;
}): Promise<{
  notFound?: boolean;
  state?: string;
  messages: Array<{ text: string }>;
}> {
  const { prisma, conversationId, text, now = new Date() } = params;

  // Serialize turns per conversationId with a Postgres transaction-scoped advisory lock
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${conversationId}))`;

      const conv = await tx.conversation.findUnique({
        where: { id: conversationId },
        include: { shipment: true },
      });

      if (!conv) {
        return { notFound: true, messages: [] };
      }

      const shipment = conv.shipment;
      if (
        conv.state === "OPTED_OUT" ||
        shipment.status === "OPTED_OUT" ||
        conv.mode === "HUMAN"
      ) {
        return { state: conv.state, messages: [] };
      }

      const priorCustomerMessages = await tx.message.count({
        where: { conversationId: conv.id, direction: "IN" },
      });
      const isFirstCustomerReply = priorCustomerMessages === 0;

      const currentLang = (conv.language as Language | null) ?? "en";
      const nextLang = resolveReplyLanguage(
        currentLang,
        text,
        isFirstCustomerReply,
      );

      await tx.message.create({
        data: {
          conversationId: conv.id,
          direction: "IN",
          author: "CUSTOMER",
          text,
        },
      });

      await tx.conversation.update({
        where: { id: conv.id },
        data: {
          language: nextLang,
          lastCustomerAt: now,
        },
      });

      const tmsApiKey = await resolveTmsKeyForShipment(
        prisma,
        shipment.tmsKeyRef,
      );
      const tmsClient = createTmsClient({
        baseUrl: getTmsBaseUrl(),
        apiKey: tmsApiKey,
        rateLimiter: new PostgresTmsRateLimiter(prisma),
      });

      const intent = await understand(text, {
        conversationId: conv.id,
        knownPii: {
          name: shipment.customerName,
          phone: shipment.phone,
          addressLine1: shipment.addressLine1,
        },
        db: tx,
        now,
      });

      const result = await handleTurn({
        conversationId: conv.id,
        conversation: {
          state: conv.state as PolicyState,
          language: nextLang,
          mode: conv.mode,
          slots: (conv.slots as PolicySlots | null) ?? {},
        },
        shipment: {
          awb: shipment.awb,
          brand: shipment.brand,
          reasonCode: shipment.reasonCode,
          status: shipment.status,
          city: shipment.city,
        },
        intent,
        now,
        tmsClient,
        db: {
          $transaction: async (fn) =>
            fn({
              conversation: {
                update: (args) =>
                  tx.conversation.update({
                    where: args.where,
                    data: {
                      state: args.data.state,
                      slots: args.data.slots as never,
                    },
                  }),
              },
              timelineEvent: {
                createMany: (args) =>
                  tx.timelineEvent.createMany({
                    data: args.data as never,
                  }),
              },
              outboxAction: {
                create: async (args) => {
                  const created = await tx.outboxAction.create({
                    data: {
                      awb: args.data.awb,
                      action: args.data.action,
                      payload: args.data.payload as never,
                      idempotencyKey: args.data.idempotencyKey,
                      status: args.data.status,
                    },
                  });
                  return {
                    id: created.id,
                    awb: created.awb,
                    action: created.action,
                    payload: created.payload as Record<string, unknown>,
                    idempotencyKey: created.idempotencyKey,
                    status: created.status,
                    attempts: created.attempts,
                    lastError: created.lastError,
                  };
                },
              },
            }),
          outboxAction: tx.outboxAction,
          timelineEvent: tx.timelineEvent as never,
          conversation: tx.conversation,
        },
        rawText: text,
      });

      if (result.newState === "OPTED_OUT") {
        await tx.optOut.upsert({
          where: { phoneHash: shipment.phoneHash },
          create: { phoneHash: shipment.phoneHash },
          update: {},
        });
        await tx.shipment.update({
          where: { awb: shipment.awb },
          data: { status: "OPTED_OUT" },
        });
      } else if (result.newState === "DONE") {
        const outcome = result.newSlots.pendingAction;
        await tx.shipment.update({
          where: { awb: shipment.awb },
          data: { status: outcome === "rto" ? "RTO" : "RESOLVED" },
        });
      } else if (result.newState === "HANDED_TO_OPS") {
        await tx.shipment.update({
          where: { awb: shipment.awb },
          data: { status: "HANDED_TO_OPS" },
        });
      }

      if (result.replies.length > 0) {
        await tx.message.createMany({
          data: result.replies.map((replyText) => ({
            conversationId: conv.id,
            direction: "OUT" as const,
            author: "AGENT" as const,
            text: replyText,
          })),
        });
      }

      return {
        state: result.newState,
        messages: result.replies.map((replyText) => ({ text: replyText })),
      };
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}
