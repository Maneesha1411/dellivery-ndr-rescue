import { getBrandConfig } from "@/config/brands";
import { openingLanguage, type Language } from "@/lib/agent/language";
import {
  renderOpeningMessage,
  renderTemplate,
} from "@/lib/agent/templates";
import { TmsNoCapacityError } from "@/lib/tms/client";
import type { TmsShipment } from "@/lib/tms/types";

export interface LifecycleConversationRow {
  id: string;
  awb: string;
  state: string;
  language: string | null;
  mode: "AGENT" | "HUMAN";
  openedAt: Date | null;
  reminderSentAt: Date | null;
  lastCustomerAt: Date | null;
  createdAt: Date;
  outcome?: string | null;
  shipment: {
    awb: string;
    brand: string;
    reasonCode: string;
    city: string;
    phoneHash: string;
    preferredLanguage: string | null;
    status: string;
  };
}

export interface LifecycleDb {
  conversation: {
    count(args: { where: Record<string, unknown> }): Promise<number>;
    findMany(args: {
      where: Record<string, unknown>;
      include?: {
        shipment: {
          select: {
            awb: true;
            brand: true;
            reasonCode: true;
            city: true;
            phoneHash: true;
            preferredLanguage: true;
            status: true;
          };
        };
      };
      select?: Record<string, boolean>;
      take?: number;
      orderBy?:
        | { createdAt: "asc" | "desc" }
        | { shipment: { attemptedAt: "asc" | "desc" } };
    }): Promise<LifecycleConversationRow[]>;
    updateMany(args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
  };
  shipment: {
    update(args: {
      where: { awb: string };
      data: { status: "IN_CONVERSATION" | "HANDED_TO_OPS" | "OPTED_OUT" };
    }): Promise<unknown>;
  };
  optOut: {
    findMany(args: {
      where: { phoneHash: { in: string[] } };
      select: { phoneHash: true };
    }): Promise<Array<{ phoneHash: string }>>;
  };
  timelineEvent: {
    findFirst(args: {
      where: { awb: string; type: string };
      select: { id: true };
    }): Promise<{ id: string } | null>;
    create(args: {
      data: {
        awb: string;
        type: string;
        data: Record<string, string | number | boolean | null>;
      };
    }): Promise<unknown>;
  };
  message: {
    create(args: {
      data: {
        conversationId: string;
        direction: "OUT";
        author: "AGENT";
        text: string;
      };
    }): Promise<unknown>;
  };
}

export interface OpeningTmsClient {
  getShipment(awb: string): Promise<TmsShipment>;
}

export interface SendOpeningsResult {
  checked: number;
  sent: number;
  skippedOptOut: number;
  skippedResolved: number;
  tmsCalls: number;
  leftOver: number;
  stoppedReason?: "capacity" | "time";
}

/**
 * Sends opening messages for newly ingested conversations (state = INIT),
 * up to `limit` (default 20) per tick. Checks OptOut (phoneHash), already-resolved
 * shipments/conversations, and TMS status/opted_out.
 */
export async function sendPendingOpenings(options: {
  db: LifecycleDb;
  tmsClient?: OpeningTmsClient;
  limit?: number;
  hasBudget?: () => boolean;
  now?: () => Date;
}): Promise<SendOpeningsResult> {
  const {
    db,
    tmsClient,
    limit = 20,
    hasBudget = () => true,
    now = () => new Date(),
  } = options;

  const pending = await db.conversation.findMany({
    where: {
      state: "INIT",
      mode: "AGENT",
      messages: { none: {} },
    },
    include: {
      shipment: {
        select: {
          awb: true,
          brand: true,
          reasonCode: true,
          city: true,
          phoneHash: true,
          preferredLanguage: true,
          status: true,
        },
      },
    },
    take: limit,
    orderBy: { shipment: { attemptedAt: "desc" } },
  });

  if (pending.length === 0) {
    const remainingInit = await db.conversation.count({
      where: { state: "INIT", mode: "AGENT" },
    });
    return {
      checked: 0,
      sent: 0,
      skippedOptOut: 0,
      skippedResolved: 0,
      tmsCalls: 0,
      leftOver: remainingInit,
    };
  }

  const phoneHashes = Array.from(
    new Set(pending.map((c) => c.shipment.phoneHash)),
  );
  const optOuts = await db.optOut.findMany({
    where: { phoneHash: { in: phoneHashes } },
    select: { phoneHash: true },
  });
  const optOutSet = new Set(optOuts.map((o) => o.phoneHash));

  const awbs = Array.from(new Set(pending.map((c) => c.awb)));
  const resolvedConvs = await db.conversation.findMany({
    where: {
      awb: { in: awbs },
      OR: [
        { state: { in: ["DONE", "OPTED_OUT"] } },
        { state: "CLOSED", outcome: { not: null } },
      ],
    },
    select: { awb: true },
  });
  const resolvedAwbSet = new Set(resolvedConvs.map((c) => c.awb));

  let sent = 0;
  let skippedOptOut = 0;
  let skippedResolved = 0;
  let tmsCalls = 0;
  let stoppedReason: "capacity" | "time" | undefined;

  for (const conv of pending) {
    if (!hasBudget()) {
      stoppedReason = "time";
      break;
    }

    if (
      optOutSet.has(conv.shipment.phoneHash) ||
      conv.shipment.status === "OPTED_OUT"
    ) {
      const claimed = await db.conversation.updateMany({
        where: { id: conv.id, state: "INIT" },
        data: { state: "OPTED_OUT" },
      });
      if (claimed.count > 0) {
        await db.shipment.update({
          where: { awb: conv.awb },
          data: { status: "OPTED_OUT" },
        });
        skippedOptOut += 1;
      }
      continue;
    }

    if (
      resolvedAwbSet.has(conv.awb) ||
      !["NEW", "IN_CONVERSATION"].includes(conv.shipment.status)
    ) {
      const claimed = await db.conversation.updateMany({
        where: { id: conv.id, state: "INIT" },
        data: { state: "CLOSED", closeReason: "ALREADY_RESOLVED" },
      });
      if (claimed.count > 0) {
        skippedResolved += 1;
      }
      continue;
    }

    let tmsOptedOut = false;
    let tmsStatus: string | null = null;
    if (tmsClient) {
      try {
        const tmsShipment = await tmsClient.getShipment(conv.awb);
        tmsCalls += 1;
        tmsOptedOut = Boolean(tmsShipment.opted_out);
        tmsStatus = tmsShipment.status;
      } catch (err) {
        if (err instanceof TmsNoCapacityError) {
          stoppedReason = "capacity";
          break;
        }
        // Proceed with local checks if TMS lookup is transiently unavailable
      }
    }

    if (tmsOptedOut) {
      const claimed = await db.conversation.updateMany({
        where: { id: conv.id, state: "INIT" },
        data: { state: "OPTED_OUT" },
      });
      if (claimed.count > 0) {
        await db.shipment.update({
          where: { awb: conv.awb },
          data: { status: "OPTED_OUT" },
        });
        skippedOptOut += 1;
      }
      continue;
    }

    if (tmsStatus !== null && tmsStatus !== "NDR") {
      const claimed = await db.conversation.updateMany({
        where: { id: conv.id, state: "INIT" },
        data: { state: "CLOSED", closeReason: "ALREADY_RESOLVED" },
      });
      if (claimed.count > 0) {
        skippedResolved += 1;
      }
      continue;
    }

    const existingOpening = await db.timelineEvent.findFirst({
      where: { awb: conv.awb, type: "OPENING_SENT" },
      select: { id: true },
    });
    if (existingOpening) {
      continue;
    }

    const lang = openingLanguage({
      preferredLanguage: conv.shipment.preferredLanguage,
      city: conv.shipment.city,
    });
    const brandConfig = getBrandConfig(conv.shipment.brand);
    const openingText = renderOpeningMessage(
      conv.shipment.reasonCode,
      lang,
      conv.shipment.brand,
      brandConfig.allowedOutcomes,
    );

    const claimed = await db.conversation.updateMany({
      where: { id: conv.id, state: "INIT" },
      data: { state: "OPENED", language: lang, openedAt: now() },
    });
    if (claimed.count === 0) {
      continue;
    }

    await db.shipment.update({
      where: { awb: conv.awb },
      data: { status: "IN_CONVERSATION" },
    });
    await db.message.create({
      data: {
        conversationId: conv.id,
        direction: "OUT",
        author: "AGENT",
        text: openingText,
      },
    });
    await db.timelineEvent.create({
      data: {
        awb: conv.awb,
        type: "OPENING_SENT",
        data: { language: lang },
      },
    });

    sent += 1;
  }

  const remainingInit = await db.conversation.count({
    where: { state: "INIT", mode: "AGENT" },
  });

  return {
    checked: pending.length,
    sent,
    skippedOptOut,
    skippedResolved,
    tmsCalls,
    leftOver: remainingInit,
    ...(stoppedReason ? { stoppedReason } : {}),
  };
}

export interface RemindersHandoffsResult {
  remindersSent: number;
  handedOff: number;
}

/**
 * Sends at most ONE reminder REMINDER_AFTER_MIN after opening if no customer reply,
 * and hands off to ops HANDOFF_AFTER_MIN after the reminder if still no reply.
 * Skips OPTED_OUT, CLOSED, DONE, HANDED_TO_OPS, and HUMAN mode conversations.
 */
export async function runRemindersAndHandoffs(options: {
  db: LifecycleDb;
  now?: () => Date;
  reminderAfterMin?: number;
  handoffAfterMin?: number;
  opsContact?: string;
}): Promise<RemindersHandoffsResult> {
  const {
    db,
    now = () => new Date(),
    reminderAfterMin = Number(process.env.REMINDER_AFTER_MIN) || 30,
    handoffAfterMin = Number(process.env.HANDOFF_AFTER_MIN) || 120,
    opsContact,
  } = options;

  const currentNow = now();
  const reminderCutoff = new Date(
    currentNow.getTime() - reminderAfterMin * 60_000,
  );
  const handoffCutoff = new Date(
    currentNow.getTime() - handoffAfterMin * 60_000,
  );

  // 1. Reminders: no customer reply, reminderSentAt is null, openedAt <= reminderCutoff
  const reminderCandidates = await db.conversation.findMany({
    where: {
      mode: "AGENT",
      state: { in: ["OPENED", "COLLECTING", "CONFIRMING"] },
      openedAt: { lte: reminderCutoff },
      reminderSentAt: null,
      lastCustomerAt: null,
      shipment: { status: { not: "OPTED_OUT" } },
    },
    include: {
      shipment: {
        select: {
          awb: true,
          brand: true,
          reasonCode: true,
          city: true,
          phoneHash: true,
          preferredLanguage: true,
          status: true,
        },
      },
    },
  });

  const reminderHashes = Array.from(
    new Set(reminderCandidates.map((c) => c.shipment.phoneHash)),
  );
  const reminderOptOuts =
    reminderHashes.length > 0
      ? await db.optOut.findMany({
          where: { phoneHash: { in: reminderHashes } },
          select: { phoneHash: true },
        })
      : [];
  const reminderOptOutSet = new Set(reminderOptOuts.map((o) => o.phoneHash));

  let remindersSent = 0;
  for (const conv of reminderCandidates) {
    if (reminderOptOutSet.has(conv.shipment.phoneHash)) {
      await db.conversation.updateMany({
        where: { id: conv.id, state: { not: "OPTED_OUT" } },
        data: { state: "OPTED_OUT" },
      });
      await db.shipment.update({
        where: { awb: conv.awb },
        data: { status: "OPTED_OUT" },
      });
      continue;
    }

    const brandConfig = getBrandConfig(conv.shipment.brand);
    const effReminderMin = brandConfig.reminderAfterMin ?? reminderAfterMin;
    const effReminderCutoffMs = currentNow.getTime() - effReminderMin * 60_000;
    if (!conv.openedAt || conv.openedAt.getTime() > effReminderCutoffMs) {
      continue;
    }

    // Atomic claim: only succeeds if reminderSentAt is still null
    const claimed = await db.conversation.updateMany({
      where: {
        id: conv.id,
        mode: "AGENT",
        reminderSentAt: null,
        lastCustomerAt: null,
      },
      data: { reminderSentAt: currentNow },
    });

    if (claimed.count === 0) {
      continue;
    }

    const lang = (conv.language as Language | null) ?? "en";
    await db.message.create({
      data: {
        conversationId: conv.id,
        direction: "OUT",
        author: "AGENT",
        text: renderTemplate("reminder", lang, { brand: conv.shipment.brand }),
      },
    });
    await db.timelineEvent.create({
      data: {
        awb: conv.awb,
        type: "REMINDER_SENT",
        data: { conversationId: conv.id },
      },
    });
    remindersSent += 1;
  }

  // 2. Handoffs: reminderSentAt <= handoffCutoff and still no customer reply
  const handoffCandidates = await db.conversation.findMany({
    where: {
      mode: "AGENT",
      state: { in: ["OPENED", "COLLECTING", "CONFIRMING"] },
      reminderSentAt: { lte: handoffCutoff },
      lastCustomerAt: null,
      shipment: { status: { not: "OPTED_OUT" } },
    },
    include: {
      shipment: {
        select: {
          awb: true,
          brand: true,
          reasonCode: true,
          city: true,
          phoneHash: true,
          preferredLanguage: true,
          status: true,
        },
      },
    },
  });

  const handoffHashes = Array.from(
    new Set(handoffCandidates.map((c) => c.shipment.phoneHash)),
  );
  const handoffOptOuts =
    handoffHashes.length > 0
      ? await db.optOut.findMany({
          where: { phoneHash: { in: handoffHashes } },
          select: { phoneHash: true },
        })
      : [];
  const handoffOptOutSet = new Set(handoffOptOuts.map((o) => o.phoneHash));

  let handedOff = 0;
  for (const conv of handoffCandidates) {
    if (handoffOptOutSet.has(conv.shipment.phoneHash)) {
      await db.conversation.updateMany({
        where: { id: conv.id, state: { not: "OPTED_OUT" } },
        data: { state: "OPTED_OUT" },
      });
      await db.shipment.update({
        where: { awb: conv.awb },
        data: { status: "OPTED_OUT" },
      });
      continue;
    }

    const brandConfig = getBrandConfig(conv.shipment.brand);
    const effHandoffMin = brandConfig.handoffAfterMin ?? handoffAfterMin;
    const effHandoffCutoffMs = currentNow.getTime() - effHandoffMin * 60_000;
    if (
      !conv.reminderSentAt ||
      conv.reminderSentAt.getTime() > effHandoffCutoffMs
    ) {
      continue;
    }

    const claimed = await db.conversation.updateMany({
      where: {
        id: conv.id,
        mode: "AGENT",
        state: { in: ["OPENED", "COLLECTING", "CONFIRMING"] },
        lastCustomerAt: null,
      },
      data: { state: "HANDED_TO_OPS" },
    });

    if (claimed.count === 0) {
      continue;
    }

    const lang = (conv.language as Language | null) ?? "en";
    await db.shipment.update({
      where: { awb: conv.awb },
      data: { status: "HANDED_TO_OPS" },
    });
    await db.message.create({
      data: {
        conversationId: conv.id,
        direction: "OUT",
        author: "AGENT",
        text: renderTemplate("handoff_to_ops", lang, {
          brand: conv.shipment.brand,
          opsContact: opsContact ?? brandConfig.supportContact,
        }),
      },
    });
    await db.timelineEvent.create({
      data: {
        awb: conv.awb,
        type: "HANDED_TO_OPS",
        data: { reason: "NO_REPLY_TIMEOUT" },
      },
    });
    handedOff += 1;
  }

  return { remindersSent, handedOff };
}
