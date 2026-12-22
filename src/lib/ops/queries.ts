import { getBrandConfig } from "@/config/brands";
import { prisma } from "@/lib/db/prisma";

const REASON_LABELS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: "Customer not reachable",
  ADDRESS_ISSUE: "Address issue",
  COD_NOT_READY: "COD not ready",
  CUSTOMER_REFUSED: "Customer refused",
  FUTURE_DELIVERY_REQUESTED: "Future delivery requested",
};

export function formatReasonCode(code: string): string {
  if (REASON_LABELS[code]) return REASON_LABELS[code];
  const lower = code.toLowerCase().replaceAll("_", " ");
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export function maskPhoneLast4(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const last4 = digits.length >= 4 ? digits.slice(-4) : digits.padStart(4, "*");
  return `******${last4}`;
}

export function getIstDayStart(now = new Date()): Date {
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const utcMidnightIst =
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) -
    5.5 * 60 * 60 * 1000;
  return new Date(utcMidnightIst);
}

export interface OpsListFilters {
  status?: string;
  reason?: string;
  brand?: string;
  language?: string;
  needsAttention?: boolean;
  q?: string;
}

export interface OpsListItem {
  id: string;
  awb: string;
  brand: string;
  reasonCode: string;
  language: string | null;
  state: string;
  mode: "AGENT" | "HUMAN";
  outcome: string | null;
  lastMessageAt: string | null;
  updatedAt: string;
  needsYouReasons: Array<
    "HANDED_TO_OPS" | "ABUSIVE" | "FAILED_WRITE" | "STALE_PENDING"
  >;
}

export interface OpsMetrics {
  rescuedCount: number;
  contactedCount: number;
  rescuedPct: number;
  totalNdrs: number;
  notContactedCount: number;
  byOutcome: Record<string, number>;
  llmCallsToday: number;
  llmCostInrToday: number;
  openingsLeftOver: number;
  outboxPending: number;
  outboxFailed: number;
}

export async function getOpsListData(filters: OpsListFilters = {}) {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - 30 * 60_000);
  const istDayStart = getIstDayStart(now);

  const [
    totalNdrs,
    contactedCount,
    notContactedCount,
    inProgressCount,
    rescuedAwbs,
    openingsLeftOver,
    outboxPending,
    outboxFailed,
    outcomeGroups,
    llmTodayAgg,
    rawConvs,
    distinctBrands,
    distinctReasons,
  ] = await Promise.all([
    prisma.shipment.count(),
    prisma.conversation.count({ where: { openedAt: { not: null } } }),
    prisma.conversation.count({ where: { state: "INIT", mode: "AGENT" } }),
    prisma.conversation.count({
      where: { outcome: null, openedAt: { not: null } },
    }),
    prisma.outboxAction.findMany({
      where: {
        status: "DONE",
        action: { in: ["reattempt", "address", "payment-mode", "rto"] },
      },
      distinct: ["awb"],
      select: { awb: true },
    }),
    prisma.conversation.count({ where: { state: "INIT", mode: "AGENT" } }),
    prisma.outboxAction.count({ where: { status: "PENDING" } }),
    prisma.outboxAction.count({ where: { status: "FAILED" } }),
    prisma.conversation.groupBy({
      by: ["outcome"],
      where: { outcome: { not: null } },
      _count: { _all: true },
    }),
    prisma.llmCall.aggregate({
      where: { createdAt: { gte: istDayStart } },
      _count: { _all: true },
      _sum: { costInr: true },
    }),
    prisma.conversation.findMany({
      where: {
        ...(filters.status ? { state: filters.status } : {}),
        ...(filters.language ? { language: filters.language } : {}),
        ...(filters.q
          ? { awb: { contains: filters.q.trim(), mode: "insensitive" } }
          : {}),
        ...(filters.brand || filters.reason
          ? {
              shipment: {
                ...(filters.brand ? { brand: filters.brand } : {}),
                ...(filters.reason ? { reasonCode: filters.reason } : {}),
              },
            }
          : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: 250,
      include: {
        shipment: {
          select: {
            brand: true,
            reasonCode: true,
            outboxActions: {
              where: {
                OR: [
                  { status: "FAILED" },
                  { status: "PENDING", createdAt: { lte: staleCutoff } },
                ],
              },
              select: { status: true, createdAt: true },
            },
            timelineEvents: {
              where: { type: "ABUSE_CLOSE" },
              take: 1,
              select: { id: true },
            },
          },
        },
        messages: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { createdAt: true },
        },
      },
    }),
    prisma.shipment.findMany({
      distinct: ["brand"],
      select: { brand: true },
      orderBy: { brand: "asc" },
    }),
    prisma.shipment.findMany({
      distinct: ["reasonCode"],
      select: { reasonCode: true },
      orderBy: { reasonCode: "asc" },
    }),
  ]);

  const byOutcome: Record<string, number> = {
    "In progress": inProgressCount,
    "Not contacted yet": notContactedCount,
  };
  for (const g of outcomeGroups) {
    if (g.outcome) {
      byOutcome[g.outcome] = g._count._all;
    }
  }

  const rescuedCount = rescuedAwbs.length;
  const rescuedPct =
    contactedCount > 0
      ? Number(((rescuedCount / contactedCount) * 100).toFixed(1))
      : 0;

  const items: OpsListItem[] = rawConvs
    .map((c) => {
      const reasons: OpsListItem["needsYouReasons"] = [];
      if (c.state === "HANDED_TO_OPS") reasons.push("HANDED_TO_OPS");
      if (c.shipment.timelineEvents.length > 0) reasons.push("ABUSIVE");
      if (c.shipment.outboxActions.some((o) => o.status === "FAILED")) {
        reasons.push("FAILED_WRITE");
      }
      if (
        c.shipment.outboxActions.some(
          (o) => o.status === "PENDING" && o.createdAt <= staleCutoff,
        )
      ) {
        reasons.push("STALE_PENDING");
      }
      const lastMsg = c.messages[0]?.createdAt ?? null;
      return {
        id: c.id,
        awb: c.awb,
        brand: c.shipment.brand,
        reasonCode: c.shipment.reasonCode,
        language: c.language,
        state: c.state,
        mode: c.mode,
        outcome: c.outcome,
        lastMessageAt: lastMsg ? lastMsg.toISOString() : null,
        updatedAt: c.updatedAt.toISOString(),
        needsYouReasons: reasons,
      };
    })
    .filter((item) =>
      filters.needsAttention ? item.needsYouReasons.length > 0 : true,
    );

  const metrics: OpsMetrics = {
    rescuedCount,
    contactedCount,
    rescuedPct,
    totalNdrs,
    notContactedCount,
    byOutcome,
    llmCallsToday: llmTodayAgg._count._all,
    llmCostInrToday: Number(llmTodayAgg._sum.costInr ?? 0),
    openingsLeftOver,
    outboxPending,
    outboxFailed,
  };

  return {
    items,
    metrics,
    filterOptions: {
      brands: distinctBrands.map((b) => b.brand),
      reasons: distinctReasons.map((r) => r.reasonCode),
    },
  };
}

export async function isConversationOptedOut(
  convState: string,
  shipmentStatus: string,
  phoneHash: string,
): Promise<boolean> {
  if (convState === "OPTED_OUT" || shipmentStatus === "OPTED_OUT") {
    return true;
  }
  const optOut = await prisma.optOut.findUnique({
    where: { phoneHash },
    select: { phoneHash: true },
  });
  return Boolean(optOut);
}

export async function getOpsConversationDetail(conversationId: string) {
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      shipment: {
        include: {
          timelineEvents: {
            orderBy: { at: "asc" },
          },
          outboxActions: {
            orderBy: { createdAt: "desc" },
          },
        },
      },
      messages: {
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!conv) return null;

  const optedOut = await isConversationOptedOut(
    conv.state,
    conv.shipment.status,
    conv.shipment.phoneHash,
  );

  const brandConfig = getBrandConfig(conv.shipment.brand);

  return {
    id: conv.id,
    awb: conv.awb,
    state: conv.state,
    mode: conv.mode,
    optedOut,
    supportContact: brandConfig.supportContact,
    allowedOutcomes: brandConfig.allowedOutcomes,
    language: conv.language,
    outcome: conv.outcome,
    closeReason: conv.closeReason,
    openedAt: conv.openedAt?.toISOString() ?? null,
    reminderSentAt: conv.reminderSentAt?.toISOString() ?? null,
    lastCustomerAt: conv.lastCustomerAt?.toISOString() ?? null,
    resolvedAt: conv.resolvedAt?.toISOString() ?? null,
    shipment: {
      awb: conv.shipment.awb,
      brand: conv.shipment.brand,
      reasonCode: conv.shipment.reasonCode,
      paymentMode: conv.shipment.paymentMode,
      codAmount: conv.shipment.codAmount,
      city: conv.shipment.city,
      pincode: conv.shipment.pincode,
      attemptNo: conv.shipment.attemptNo,
      attemptedAt: conv.shipment.attemptedAt.toISOString(),
      status: conv.shipment.status,
      maskedPhone: maskPhoneLast4(conv.shipment.phone),
      maskedAddress: "[MASKED]",
      maskedCustomerName: "[MASKED]",
    },
    messages: conv.messages.map((m) => ({
      id: m.id,
      direction: m.direction,
      author: m.author,
      text: m.text,
      createdAt: m.createdAt.toISOString(),
    })),
    timelineEvents: conv.shipment.timelineEvents.map((t) => ({
      id: t.id,
      type: t.type,
      data: t.data,
      at: t.at.toISOString(),
    })),
    outboxActions: conv.shipment.outboxActions.map((o) => ({
      id: o.id,
      action: o.action,
      payload: o.payload,
      status: o.status,
      attempts: o.attempts,
      lastError: o.lastError,
      doneAt: o.doneAt?.toISOString() ?? null,
      createdAt: o.createdAt.toISOString(),
    })),
  };
}
