import type { PrismaClient } from "@/generated/prisma/client";
import { getBrandConfig } from "@/config/brands";
import {
  resolveTmsKeyForShipment,
  upsertEncryptedTmsKey,
} from "@/lib/db/tms-keys";
import { hashPhone } from "@/lib/intake";
import {
  enqueueOutboxAction,
  formatDoneMessage,
  runOutboxAction,
  type OutboxActionRecord,
} from "@/lib/outbox/outbox";
import { createTmsClient } from "@/lib/tms/client";
import { PostgresTmsRateLimiter } from "@/lib/tms/rate-limiter";
import { isNonActionableShipmentStatus } from "./handle-turn";
import {
  openingLanguage,
  resolveReplyLanguage,
  type Language,
} from "./language";
import { step, type PolicySlots, type PolicyState } from "./policy";
import { renderOpeningMessage, renderTemplate } from "./templates";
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
    const existingActive = await prisma.conversation.findFirst({
      where: {
        awb: ndr.awb,
        state: { notIn: ["CLOSED", "DONE", "OPTED_OUT"] },
      },
      select: { id: true },
    });
    if (existingActive) {
      await prisma.conversation.update({
        where: { id: existingActive.id },
        data: { state: "OPTED_OUT" },
      });
      return { conversation_id: existingActive.id, messages: [] };
    }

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

  // Reuse existing active conversation for this AWB if one already exists
  const existingActive = await prisma.conversation.findFirst({
    where: {
      awb: ndr.awb,
      state: { notIn: ["CLOSED", "DONE", "OPTED_OUT"] },
    },
    include: {
      messages: {
        orderBy: { createdAt: "asc" },
        select: { text: true },
      },
    },
  });

  if (existingActive) {
    if (existingActive.state === "INIT" && existingActive.messages.length === 0) {
      const brandConfig = getBrandConfig(ndr.brand);
      const openingText = renderOpeningMessage(
        ndr.reason_code,
        lang,
        ndr.brand,
        brandConfig.allowedOutcomes,
      );

      await prisma.$transaction(async (tx) => {
        await tx.conversation.update({
          where: { id: existingActive.id },
          data: { state: "OPENED", language: lang, openedAt: new Date() },
        });
        await tx.message.create({
          data: {
            conversationId: existingActive.id,
            direction: "OUT",
            author: "AGENT",
            text: openingText,
          },
        });
        const hasOpeningEvent = await tx.timelineEvent.findFirst({
          where: { awb: ndr.awb, type: "OPENING_SENT" },
          select: { id: true },
        });
        if (!hasOpeningEvent) {
          await tx.timelineEvent.create({
            data: {
              awb: ndr.awb,
              type: "OPENING_SENT",
              data: { language: lang },
            },
          });
        }
      });

      return {
        conversation_id: existingActive.id,
        messages: [{ text: openingText }],
      };
    }

    return {
      conversation_id: existingActive.id,
      messages: existingActive.messages.map((m) => ({ text: m.text })),
    };
  }

  const brandConfig = getBrandConfig(ndr.brand);
  const openingText = renderOpeningMessage(
    ndr.reason_code,
    lang,
    ndr.brand,
    brandConfig.allowedOutcomes,
  );

  const conv = await prisma.$transaction(async (tx) => {
    const createdConv = await tx.conversation.create({
      data: {
        awb: ndr.awb,
        state: "OPENED",
        language: lang,
        mode: "AGENT",
        openedAt: new Date(),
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
        type: "OPENING_SENT",
        data: { language: lang },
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
  opsContact?: string;
}): Promise<{
  notFound?: boolean;
  state?: string;
  messages: Array<{ text: string }>;
}> {
  const {
    prisma,
    conversationId,
    text,
    now = new Date(),
    opsContact: opsContactOverride,
  } = params;

  // 1. Pre-fetch outside any transaction for LLM understanding & pincode check
  const initialConv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { shipment: true },
  });

  if (!initialConv) {
    return { notFound: true, messages: [] };
  }
  const opsContact =
    opsContactOverride ?? getBrandConfig(initialConv.shipment.brand).supportContact;

  if (
    initialConv.state === "OPTED_OUT" ||
    initialConv.state === "CLOSED" ||
    initialConv.shipment.status === "OPTED_OUT" ||
    initialConv.mode === "HUMAN"
  ) {
    return { state: initialConv.state, messages: [] };
  }

  const initialOptOut = await prisma.optOut.findUnique({
    where: { phoneHash: initialConv.shipment.phoneHash },
    select: { phoneHash: true },
  });
  if (initialOptOut) {
    await prisma.$transaction([
      prisma.conversation.update({
        where: { id: initialConv.id },
        data: { state: "OPTED_OUT" },
      }),
      prisma.shipment.update({
        where: { awb: initialConv.shipment.awb },
        data: { status: "OPTED_OUT" },
      }),
    ]);
    return { state: "OPTED_OUT", messages: [] };
  }

  if (isNonActionableShipmentStatus(initialConv.shipment.status)) {
    return closeConversationTooLate({
      prisma,
      conversationId,
      text,
      now,
      opsContact,
      source: "local",
      shipmentStatus: initialConv.shipment.status,
    });
  }

  const initialSlots = (initialConv.slots ?? {}) as PolicySlots;
  const intent = await understand(text, {
    conversationId: initialConv.id,
    knownPii: {
      name: initialConv.shipment.customerName,
      phone: initialConv.shipment.phone,
      addressLine1: initialConv.shipment.addressLine1,
    },
    db: prisma,
    now,
    expectingField: initialSlots.expectingField,
  });

  const tmsApiKey = await resolveTmsKeyForShipment(
    prisma,
    initialConv.shipment.tmsKeyRef,
  );
  const tmsClient = createTmsClient({
    baseUrl: getTmsBaseUrl(),
    apiKey: tmsApiKey,
    rateLimiter: new PostgresTmsRateLimiter(prisma),
  });

  let pincodeUsable: boolean | undefined;
  let pincodeCheckedEvent:
    | { type: "PINCODE_CHECKED"; data: Record<string, unknown> }
    | undefined;
  const candidatePin = intent.address?.pincode;
  if (candidatePin && /^\d{6}$/.test(candidatePin)) {
    try {
      const check = await tmsClient.checkPincode(candidatePin);
      pincodeUsable = check.usable;
      pincodeCheckedEvent = {
        type: "PINCODE_CHECKED",
        data: {
          pincode: candidatePin,
          valid: check.valid,
          serviceable: check.serviceable,
        },
      };
    } catch {
      pincodeUsable = undefined;
    }
  }

  // Preview step() outside the DB transaction so any TMS status lookup stays outside the transaction
  const preview = step(
    {
      state: initialConv.state as PolicyState,
      language: (initialConv.language as Language | null) ?? "en",
      mode: initialConv.mode,
      slots: initialSlots,
    },
    {
      awb: initialConv.shipment.awb,
      brand: initialConv.shipment.brand,
      reasonCode: initialConv.shipment.reasonCode,
      status: initialConv.shipment.status,
      city: initialConv.shipment.city,
    },
    intent,
    now,
    { pincodeUsable, opsContact, rawText: text },
  );

  if (preview.outboxActions.some((a) => a.action !== "opt-out")) {
    let tmsStatus: string | undefined;
    try {
      const tmsShipment = await tmsClient.getShipment(initialConv.shipment.awb);
      tmsStatus = tmsShipment?.status;
    } catch {
      // Transient TMS failure: proceed to enqueue PENDING outbox action
    }
    if (tmsStatus && tmsStatus !== "NDR") {
      if (isNonActionableShipmentStatus(tmsStatus)) {
        return closeConversationTooLate({
          prisma,
          conversationId,
          text,
          now,
          opsContact,
          source: "tms",
          shipmentStatus: tmsStatus,
          pincodeCheckedEvent,
        });
      }
      return handoffStatusChanged({
        prisma,
        conversationId,
        text,
        now,
        opsContact,
        shipmentStatus: tmsStatus,
        pincodeCheckedEvent,
      });
    }
  }

  // 2. Short transaction: advisory lock -> re-read state -> pure step() -> persist & enqueue outbox
  const txOutcome = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${conversationId}))`;

    const conv = await tx.conversation.findUnique({
      where: { id: conversationId },
      include: { shipment: true },
    });

    if (!conv) {
      return { kind: "not_found" as const };
    }

    const shipment = conv.shipment;
    if (
      conv.state === "OPTED_OUT" ||
      conv.state === "CLOSED" ||
      shipment.status === "OPTED_OUT" ||
      conv.mode === "HUMAN"
    ) {
      return { kind: "early_exit" as const, state: conv.state };
    }

    const txOptOut = await tx.optOut.findUnique({
      where: { phoneHash: shipment.phoneHash },
      select: { phoneHash: true },
    });
    if (txOptOut) {
      await tx.conversation.update({
        where: { id: conv.id },
        data: { state: "OPTED_OUT" },
      });
      await tx.shipment.update({
        where: { awb: shipment.awb },
        data: { status: "OPTED_OUT" },
      });
      return { kind: "early_exit" as const, state: "OPTED_OUT" };
    }

    if (isNonActionableShipmentStatus(shipment.status)) {
      const priorCustomerMessages = await tx.message.count({
        where: { conversationId: conv.id, direction: "IN" },
      });
      const nextLang = resolveReplyLanguage(
        (conv.language as Language | null) ?? "en",
        text,
        priorCustomerMessages === 0,
      );
      const replyText = renderTemplate("too_late", nextLang, {
        brand: shipment.brand,
        opsContact,
      });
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
          state: "CLOSED",
          closeReason: "NO_LONGER_ACTIONABLE",
          language: nextLang,
          lastCustomerAt: now,
        },
      });
      await tx.timelineEvent.create({
        data: {
          awb: shipment.awb,
          type: "NO_LONGER_ACTIONABLE",
          data: { source: "local", shipmentStatus: shipment.status } as never,
        },
      });
      await tx.message.create({
        data: {
          conversationId: conv.id,
          direction: "OUT",
          author: "AGENT",
          text: replyText,
        },
      });
      return { kind: "too_late" as const, replyText };
    }

    const priorCustomerMessages = await tx.message.count({
      where: { conversationId: conv.id, direction: "IN" },
    });
    const nextLang = resolveReplyLanguage(
      (conv.language as Language | null) ?? "en",
      text,
      priorCustomerMessages === 0,
    );

    await tx.message.create({
      data: {
        conversationId: conv.id,
        direction: "IN",
        author: "CUSTOMER",
        text,
      },
    });

    const result = step(
      {
        state: conv.state as PolicyState,
        language: nextLang,
        mode: conv.mode,
        slots: (conv.slots as PolicySlots | null) ?? {},
      },
      {
        awb: shipment.awb,
        brand: shipment.brand,
        reasonCode: shipment.reasonCode,
        status: shipment.status,
        city: shipment.city,
      },
      intent,
      now,
      { pincodeUsable, opsContact, rawText: text },
    );

    await tx.conversation.update({
      where: { id: conv.id },
      data: {
        state: result.newState,
        slots: result.newSlots as never,
        language: nextLang,
        lastCustomerAt: now,
      },
    });

    const txTimelineEvents = [
      ...(pincodeCheckedEvent ? [pincodeCheckedEvent] : []),
      ...result.timelineEvents,
    ];
    if (txTimelineEvents.length > 0) {
      await tx.timelineEvent.createMany({
        data: txTimelineEvents.map((e) => ({
          awb: shipment.awb,
          type: e.type,
          data: e.data as never,
        })),
      });
    }

    const enqueued: OutboxActionRecord[] = [];
    for (const act of result.outboxActions) {
      const rec = await enqueueOutboxAction(
        {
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
        },
        {
          awb: shipment.awb,
          action: act.action,
          payload: act.payload,
        },
      );
      enqueued.push(rec);
    }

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
    } else if (result.newState === "HANDED_TO_OPS") {
      await tx.shipment.update({
        where: { awb: shipment.awb },
        data: { status: "HANDED_TO_OPS" },
      });
    }

    if (!result.pendingWrite && result.replies.length > 0) {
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
      kind: "processed" as const,
      convId: conv.id,
      language: nextLang,
      shipment,
      result,
      enqueued,
    };
  });

  if (txOutcome.kind === "not_found") {
    return { notFound: true, messages: [] };
  }
  if (txOutcome.kind === "early_exit") {
    return { state: txOutcome.state, messages: [] };
  }
  if (txOutcome.kind === "too_late") {
    return { state: "CLOSED", messages: [{ text: txOutcome.replyText }] };
  }

  const { result, enqueued, shipment, language, convId } = txOutcome;

  if (enqueued.length === 0) {
    return {
      state: result.newState,
      messages: result.replies.map((replyText) => ({ text: replyText })),
    };
  }

  // 3. Outside any transaction: run EVERY enqueued outbox action in order
  let lastResponse = null;
  let failedResult: { pending: boolean; action: string } | null = null;

  for (const record of enqueued) {
    const outboxResult = await runOutboxAction(
      {
        outboxAction: prisma.outboxAction,
        timelineEvent: prisma.timelineEvent as never,
      },
      tmsClient,
      record,
      shipment.city,
    );

    if (outboxResult.ok) {
      lastResponse = outboxResult.response;
      continue;
    }

    failedResult = { pending: outboxResult.pending, action: record.action };
    break;
  }

  if (!result.pendingWrite) {
    return {
      state: result.newState,
      messages: result.replies.map((replyText) => ({ text: replyText })),
    };
  }

  const primaryRecord = enqueued[enqueued.length - 1];
  let finalState: string = result.newState;
  let finalReply: string;

  if (!failedResult && lastResponse) {
    finalState = primaryRecord.action === "opt-out" ? "OPTED_OUT" : "DONE";
    finalReply = formatDoneMessage(
      primaryRecord,
      lastResponse,
      language,
      shipment.brand,
    );
  } else if (failedResult?.pending) {
    finalReply = renderTemplate("request_saved", language, {
      brand: shipment.brand,
    });
  } else {
    finalState = "HANDED_TO_OPS";
    finalReply = renderTemplate("handoff_to_ops", language, {
      brand: shipment.brand,
      opsContact,
    });
  }

  // 4. Short final transaction: persist final state, shipment status, and reply message
  await prisma.$transaction(async (tx) => {
    if (!failedResult && lastResponse) {
      await tx.conversation.update({
        where: { id: convId },
        data: {
          state: finalState,
          resolvedAt: now,
          outcome: primaryRecord.action,
        },
      });
      await tx.shipment.update({
        where: { awb: shipment.awb },
        data: { status: primaryRecord.action === "rto" ? "RTO" : "RESOLVED" },
      });
    } else if (failedResult && !failedResult.pending) {
      await tx.conversation.update({
        where: { id: convId },
        data: { state: "HANDED_TO_OPS" },
      });
      await tx.shipment.update({
        where: { awb: shipment.awb },
        data: { status: "HANDED_TO_OPS" },
      });
      await tx.timelineEvent.create({
        data: {
          awb: shipment.awb,
          type: "HANDED_TO_OPS",
          data: {
            reason: "TMS_VALIDATION_ERROR",
            action: failedResult.action,
          },
        },
      });
    }

    await tx.message.create({
      data: {
        conversationId: convId,
        direction: "OUT",
        author: "AGENT",
        text: finalReply,
      },
    });
  });

  return {
    state: finalState,
    messages: [{ text: finalReply }],
  };
}

async function closeConversationTooLate(params: {
  prisma: PrismaClient;
  conversationId: string;
  text: string;
  now: Date;
  opsContact: string;
  source: "local" | "tms";
  shipmentStatus: string;
  pincodeCheckedEvent?: { type: "PINCODE_CHECKED"; data: Record<string, unknown> };
}): Promise<{
  notFound?: boolean;
  state?: string;
  messages: Array<{ text: string }>;
}> {
  const {
    prisma,
    conversationId,
    text,
    now,
    opsContact,
    source,
    shipmentStatus,
    pincodeCheckedEvent,
  } = params;

  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${conversationId}))`;

    const conv = await tx.conversation.findUnique({
      where: { id: conversationId },
      include: { shipment: true },
    });

    if (!conv) {
      return { kind: "not_found" as const };
    }
    if (
      conv.state === "OPTED_OUT" ||
      conv.state === "CLOSED" ||
      conv.shipment.status === "OPTED_OUT" ||
      conv.mode === "HUMAN"
    ) {
      return { kind: "early_exit" as const, state: conv.state };
    }

    const txOptOut = await tx.optOut.findUnique({
      where: { phoneHash: conv.shipment.phoneHash },
      select: { phoneHash: true },
    });
    if (txOptOut) {
      await tx.conversation.update({
        where: { id: conv.id },
        data: { state: "OPTED_OUT" },
      });
      await tx.shipment.update({
        where: { awb: conv.shipment.awb },
        data: { status: "OPTED_OUT" },
      });
      return { kind: "early_exit" as const, state: "OPTED_OUT" };
    }

    const priorCustomerMessages = await tx.message.count({
      where: { conversationId: conv.id, direction: "IN" },
    });
    const nextLang = resolveReplyLanguage(
      (conv.language as Language | null) ?? "en",
      text,
      priorCustomerMessages === 0,
    );
    const replyText = renderTemplate("too_late", nextLang, {
      brand: conv.shipment.brand,
      opsContact,
    });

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
        state: "CLOSED",
        closeReason: "NO_LONGER_ACTIONABLE",
        language: nextLang,
        lastCustomerAt: now,
      },
    });
    const events = [
      ...(pincodeCheckedEvent ? [pincodeCheckedEvent] : []),
      {
        type: "NO_LONGER_ACTIONABLE",
        data: { source, shipmentStatus },
      },
    ];
    await tx.timelineEvent.createMany({
      data: events.map((e) => ({
        awb: conv.shipment.awb,
        type: e.type,
        data: e.data as never,
      })),
    });
    await tx.message.create({
      data: {
        conversationId: conv.id,
        direction: "OUT",
        author: "AGENT",
        text: replyText,
      },
    });

    return { kind: "closed" as const, replyText };
  });

  if (outcome.kind === "not_found") {
    return { notFound: true, messages: [] };
  }
  if (outcome.kind === "early_exit") {
    return { state: outcome.state, messages: [] };
  }
  return { state: "CLOSED", messages: [{ text: outcome.replyText }] };
}

async function handoffStatusChanged(params: {
  prisma: PrismaClient;
  conversationId: string;
  text: string;
  now: Date;
  opsContact: string;
  shipmentStatus: string;
  pincodeCheckedEvent?: { type: "PINCODE_CHECKED"; data: Record<string, unknown> };
}): Promise<{
  notFound?: boolean;
  state?: string;
  messages: Array<{ text: string }>;
}> {
  const {
    prisma,
    conversationId,
    text,
    now,
    opsContact,
    shipmentStatus,
    pincodeCheckedEvent,
  } = params;

  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${conversationId}))`;

    const conv = await tx.conversation.findUnique({
      where: { id: conversationId },
      include: { shipment: true },
    });

    if (!conv) {
      return { kind: "not_found" as const };
    }
    if (
      conv.state === "OPTED_OUT" ||
      conv.state === "CLOSED" ||
      conv.shipment.status === "OPTED_OUT" ||
      conv.mode === "HUMAN"
    ) {
      return { kind: "early_exit" as const, state: conv.state };
    }

    const txOptOut = await tx.optOut.findUnique({
      where: { phoneHash: conv.shipment.phoneHash },
      select: { phoneHash: true },
    });
    if (txOptOut) {
      await tx.conversation.update({
        where: { id: conv.id },
        data: { state: "OPTED_OUT" },
      });
      await tx.shipment.update({
        where: { awb: conv.shipment.awb },
        data: { status: "OPTED_OUT" },
      });
      return { kind: "early_exit" as const, state: "OPTED_OUT" };
    }

    const priorCustomerMessages = await tx.message.count({
      where: { conversationId: conv.id, direction: "IN" },
    });
    const nextLang = resolveReplyLanguage(
      (conv.language as Language | null) ?? "en",
      text,
      priorCustomerMessages === 0,
    );
    const replyText = renderTemplate("handoff_to_ops", nextLang, {
      brand: conv.shipment.brand,
      opsContact,
    });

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
        state: "HANDED_TO_OPS",
        language: nextLang,
        lastCustomerAt: now,
      },
    });
    await tx.shipment.update({
      where: { awb: conv.shipment.awb },
      data: { status: "HANDED_TO_OPS" },
    });
    const events = [
      ...(pincodeCheckedEvent ? [pincodeCheckedEvent] : []),
      {
        type: "HANDED_TO_OPS",
        data: {
          reason: "SHIPMENT_STATUS_CHANGED",
          source: "tms",
          shipmentStatus,
        },
      },
    ];
    await tx.timelineEvent.createMany({
      data: events.map((e) => ({
        awb: conv.shipment.awb,
        type: e.type,
        data: e.data as never,
      })),
    });
    await tx.message.create({
      data: {
        conversationId: conv.id,
        direction: "OUT",
        author: "AGENT",
        text: replyText,
      },
    });

    return { kind: "handed_to_ops" as const, replyText };
  });

  if (outcome.kind === "not_found") {
    return { notFound: true, messages: [] };
  }
  if (outcome.kind === "early_exit") {
    return { state: outcome.state, messages: [] };
  }
  return { state: "HANDED_TO_OPS", messages: [{ text: outcome.replyText }] };
}
