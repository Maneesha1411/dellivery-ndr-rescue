import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { getBrandConfig } from "@/config/brands";
import { prisma } from "@/lib/db/prisma";

export function maskPhoneLast4(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const last4 = digits.length >= 4 ? digits.slice(-4) : digits.padStart(4, "*");
  return `******${last4}`;
}

/**
 * Converts YYYY-MM-DD IST date bounds into [startUtc, endExclusiveUtc)
 * using +05:30 IST day boundaries.
 */
export function istDateRangeToUtc(
  from?: string,
  to?: string,
): { startUtc: Date | null; endExclusiveUtc: Date | null } {
  const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;
  const startUtc =
    from && isoDateRe.test(from) ? new Date(`${from}T00:00:00+05:30`) : null;
  let endExclusiveUtc: Date | null = null;
  if (to && isoDateRe.test(to)) {
    const toStart = new Date(`${to}T00:00:00+05:30`);
    endExclusiveUtc = new Date(toStart.getTime() + 24 * 60 * 60 * 1000);
  }
  return { startUtc, endExclusiveUtc };
}

export interface OpsListFilters {
  status?: string;
  reason?: string;
  brand?: string;
  language?: string;
  needsAttention?: boolean;
  q?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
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
  ndrsReceived: number;
  contacted: number;
  replied: number;
  resolved: number;
  rescuedCount: number;
  rescuedPctAll: number;
  rescuedPctContacted: number;
  rtoConfirmed: number;
  handedToOps: number;
  optedOut: number;
  notContactedYet: number;
  newNdrsContacted: number;
  medianContactMin: number | null;
  contactedWithin30mPct: number;
  backlogCount: number;
  backlogContacted: number;
  backlogMedianContactMin: number | null;
  medianResolveMin: number | null;
  llmCalls: number;
  llmCostInr: number;
  inrPerRescue: number | null;
  outboxPending: number;
  outboxFailed: number;
  reattemptSuccessNote: string;
}

export interface RawSqlMetricsRow {
  ndrs_received: number;
  contacted: number;
  replied: number;
  resolved: number;
  handed_to_ops: number;
  opted_out: number;
  not_contacted_yet: number;
  new_ndrs_contacted: number;
  median_contact_min: number | null;
  contacted_within_30m_pct: number;
  backlog_count: number;
  backlog_contacted: number;
  backlog_median_contact_min: number | null;
  median_resolve_min: number | null;
  rescued_count: number;
  rto_confirmed: number;
  outbox_pending: number;
  outbox_failed: number;
  llm_calls: number;
  llm_cost_inr: number;
  inr_per_rescue: number | null;
  rescued_pct_all: number;
  rescued_pct_contacted: number;
}

export async function getOpsMetricsSql(
  db: Pick<PrismaClient, "$queryRaw">,
  filters: { brand?: string; from?: string; to?: string; goLiveAt?: Date } = {},
): Promise<OpsMetrics> {
  const brand = filters.brand?.trim() || null;
  const { startUtc, endExclusiveUtc } = istDateRangeToUtc(
    filters.from,
    filters.to,
  );
  const envGoLiveRaw = process.env.GO_LIVE_AT?.trim();
  if (envGoLiveRaw && Number.isNaN(Date.parse(envGoLiveRaw))) {
    throw new Error(
      "Invalid GO_LIVE_AT environment variable: must be a valid date/timestamp",
    );
  }
  const envGoLiveDate =
    filters.goLiveAt ?? (envGoLiveRaw ? new Date(envGoLiveRaw) : null);

  const rows = await db.$queryRaw<RawSqlMetricsRow[]>`
    WITH go_live AS (
      SELECT COALESCE(
        ${envGoLiveDate}::timestamptz,
        (SELECT MIN("createdAt") FROM "Shipment"),
        (SELECT MIN("updatedAt") FROM "IntakeCursor"),
        NOW()
      ) AS go_live_at
    ),
    filtered_shipments AS (
      SELECT awb, "attemptedAt"
      FROM "Shipment"
      WHERE (${brand}::text IS NULL OR brand = ${brand})
        AND (${startUtc}::timestamptz IS NULL OR "createdAt" >= ${startUtc})
        AND (${endExclusiveUtc}::timestamptz IS NULL OR "createdAt" < ${endExclusiveUtc})
    ),
    conv_stats AS (
      SELECT
        COUNT(*) FILTER (WHERE c."openedAt" IS NOT NULL)::int AS contacted,
        COUNT(*) FILTER (WHERE c."lastCustomerAt" IS NOT NULL)::int AS replied,
        COUNT(*) FILTER (WHERE c."state" = 'HANDED_TO_OPS' AND c."mode" = 'AGENT')::int AS handed_to_ops,
        COUNT(*) FILTER (WHERE c."state" = 'OPTED_OUT')::int AS opted_out,
        COUNT(*) FILTER (WHERE c."state" = 'INIT' AND c."mode" = 'AGENT')::int AS not_contacted_yet,
        COUNT(*) FILTER (
          WHERE c."openedAt" IS NOT NULL AND fs."attemptedAt" >= gl.go_live_at
        )::int AS new_ndrs_contacted,
        PERCENTILE_CONT(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM (c."openedAt" - fs."attemptedAt")) / 60.0
        ) FILTER (
          WHERE c."openedAt" IS NOT NULL AND fs."attemptedAt" >= gl.go_live_at
        ) AS median_contact_min,
        CASE
          WHEN COUNT(*) FILTER (WHERE c."openedAt" IS NOT NULL AND fs."attemptedAt" >= gl.go_live_at) > 0
            THEN ROUND(
              (COUNT(*) FILTER (
                WHERE c."openedAt" IS NOT NULL
                  AND fs."attemptedAt" >= gl.go_live_at
                  AND c."openedAt" <= fs."attemptedAt" + INTERVAL '30 minutes'
              )::numeric / COUNT(*) FILTER (WHERE c."openedAt" IS NOT NULL AND fs."attemptedAt" >= gl.go_live_at)) * 100,
              1
            )::double precision
          ELSE 0
        END AS contacted_within_30m_pct,
        (SELECT COUNT(*)::int FROM filtered_shipments fs2, go_live gl2 WHERE fs2."attemptedAt" < gl2.go_live_at) AS backlog_count,
        COUNT(*) FILTER (
          WHERE c."openedAt" IS NOT NULL AND fs."attemptedAt" < gl.go_live_at
        )::int AS backlog_contacted,
        PERCENTILE_CONT(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM (c."openedAt" - fs."attemptedAt")) / 60.0
        ) FILTER (
          WHERE c."openedAt" IS NOT NULL AND fs."attemptedAt" < gl.go_live_at
        ) AS backlog_median_contact_min
      FROM "Conversation" c
      INNER JOIN filtered_shipments fs ON fs.awb = c.awb
      CROSS JOIN go_live gl
    ),
    first_outcome AS (
      SELECT
        o.awb,
        MIN(COALESCE(o."doneAt", o."updatedAt")) AS first_done_at
      FROM "OutboxAction" o
      INNER JOIN filtered_shipments fs ON fs.awb = o.awb
      WHERE o.status = 'DONE'
        AND o.action IN ('reattempt', 'address', 'payment-mode', 'rto')
      GROUP BY o.awb
    ),
    resolve_times AS (
      SELECT
        EXTRACT(EPOCH FROM (fo.first_done_at - MIN(c."openedAt"))) / 60.0 AS resolve_min
      FROM first_outcome fo
      INNER JOIN "Conversation" c ON c.awb = fo.awb
      WHERE c."openedAt" IS NOT NULL
        AND COALESCE(c."closeReason", '') <> 'ALREADY_RESOLVED'
        AND fo.first_done_at >= c."openedAt"
      GROUP BY fo.awb, fo.first_done_at
    ),
    outbox_stats AS (
      SELECT
        COUNT(DISTINCT o.awb) FILTER (
          WHERE o.status = 'DONE'
            AND o.action IN ('reattempt', 'address', 'payment-mode', 'rto')
        )::int AS rescued_count,
        COUNT(DISTINCT o.awb) FILTER (
          WHERE o.status = 'DONE' AND o.action = 'rto'
        )::int AS rto_confirmed,
        COUNT(*) FILTER (WHERE o.status = 'PENDING')::int AS outbox_pending,
        COUNT(*) FILTER (WHERE o.status = 'FAILED')::int AS outbox_failed
      FROM "OutboxAction" o
      INNER JOIN filtered_shipments fs ON fs.awb = o.awb
    ),
    llm_stats AS (
      SELECT
        COUNT(*)::int AS llm_calls,
        COALESCE(SUM(l."costInr"), 0)::double precision AS llm_cost_inr
      FROM "LlmCall" l
      INNER JOIN "Conversation" c ON c.id = l."conversationId"
      INNER JOIN filtered_shipments fs ON fs.awb = c.awb
    )
    SELECT
      (SELECT COUNT(*)::int FROM filtered_shipments) AS ndrs_received,
      cs.contacted,
      cs.replied,
      os.rescued_count AS resolved,
      cs.handed_to_ops,
      cs.opted_out,
      cs.not_contacted_yet,
      cs.new_ndrs_contacted,
      cs.median_contact_min,
      cs.contacted_within_30m_pct,
      cs.backlog_count,
      cs.backlog_contacted,
      cs.backlog_median_contact_min,
      (
        SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY resolve_min)
        FROM resolve_times
      ) AS median_resolve_min,
      os.rescued_count,
      os.rto_confirmed,
      os.outbox_pending,
      os.outbox_failed,
      ls.llm_calls,
      ls.llm_cost_inr,
      CASE
        WHEN os.rescued_count > 0 THEN ls.llm_cost_inr / os.rescued_count
        ELSE NULL
      END AS inr_per_rescue,
      CASE
        WHEN (SELECT COUNT(*) FROM filtered_shipments) > 0
          THEN ROUND((os.rescued_count::numeric / (SELECT COUNT(*) FROM filtered_shipments)) * 100, 1)::double precision
        ELSE 0
      END AS rescued_pct_all,
      CASE
        WHEN cs.contacted > 0
          THEN ROUND((os.rescued_count::numeric / cs.contacted) * 100, 1)::double precision
        ELSE 0
      END AS rescued_pct_contacted
    FROM conv_stats cs, outbox_stats os, llm_stats ls;
  `;

  const row = rows[0];
  if (!row) {
    return {
      ndrsReceived: 0,
      contacted: 0,
      replied: 0,
      resolved: 0,
      rescuedCount: 0,
      rescuedPctAll: 0,
      rescuedPctContacted: 0,
      rtoConfirmed: 0,
      handedToOps: 0,
      optedOut: 0,
      notContactedYet: 0,
      newNdrsContacted: 0,
      medianContactMin: null,
      contactedWithin30mPct: 0,
      backlogCount: 0,
      backlogContacted: 0,
      backlogMedianContactMin: null,
      medianResolveMin: null,
      llmCalls: 0,
      llmCostInr: 0,
      inrPerRescue: null,
      outboxPending: 0,
      outboxFailed: 0,
      reattemptSuccessNote: "n/a - needs delivery outcome from TMS",
    };
  }

  return {
    ndrsReceived: Number(row.ndrs_received),
    contacted: Number(row.contacted),
    replied: Number(row.replied),
    resolved: Number(row.resolved),
    rescuedCount: Number(row.rescued_count),
    rescuedPctAll: Number(row.rescued_pct_all),
    rescuedPctContacted: Number(row.rescued_pct_contacted),
    rtoConfirmed: Number(row.rto_confirmed),
    handedToOps: Number(row.handed_to_ops),
    optedOut: Number(row.opted_out),
    notContactedYet: Number(row.not_contacted_yet),
    newNdrsContacted: Number(row.new_ndrs_contacted),
    medianContactMin:
      row.median_contact_min !== null ? Number(row.median_contact_min) : null,
    contactedWithin30mPct: Number(row.contacted_within_30m_pct),
    backlogCount: Number(row.backlog_count),
    backlogContacted: Number(row.backlog_contacted),
    backlogMedianContactMin:
      row.backlog_median_contact_min !== null
        ? Number(row.backlog_median_contact_min)
        : null,
    medianResolveMin:
      row.median_resolve_min !== null ? Number(row.median_resolve_min) : null,
    llmCalls: Number(row.llm_calls),
    llmCostInr: Number(row.llm_cost_inr),
    inrPerRescue:
      row.inr_per_rescue !== null ? Number(row.inr_per_rescue) : null,
    outboxPending: Number(row.outbox_pending),
    outboxFailed: Number(row.outbox_failed),
    reattemptSuccessNote: "n/a - needs delivery outcome from TMS",
  };
}

export const OPS_DEFAULT_PAGE_SIZE = 50;

export function buildNeedsAttentionWhere(
  staleCutoff: Date,
): Prisma.ConversationWhereInput {
  return {
    OR: [
      { state: "HANDED_TO_OPS", mode: "AGENT" },
      {
        shipment: {
          outboxActions: {
            some: {
              OR: [
                { status: "FAILED" },
                { status: "PENDING", createdAt: { lte: staleCutoff } },
              ],
            },
          },
        },
      },
      {
        shipment: {
          timelineEvents: {
            some: { type: "ABUSE_CLOSE" },
          },
        },
      },
    ],
  };
}

export function getNeedsYouReasons(
  conv: {
    state: string;
    mode: "AGENT" | "HUMAN";
    shipment: {
      outboxActions: Array<{ status: string; createdAt: Date }>;
      timelineEvents: Array<{ id: string }>;
    };
  },
  staleCutoff: Date,
): OpsListItem["needsYouReasons"] {
  const reasons: OpsListItem["needsYouReasons"] = [];
  if (conv.state === "HANDED_TO_OPS" && conv.mode === "AGENT") {
    reasons.push("HANDED_TO_OPS");
  }
  if (conv.shipment.timelineEvents.length > 0) {
    reasons.push("ABUSIVE");
  }
  if (conv.shipment.outboxActions.some((o) => o.status === "FAILED")) {
    reasons.push("FAILED_WRITE");
  }
  if (
    conv.shipment.outboxActions.some(
      (o) => o.status === "PENDING" && o.createdAt <= staleCutoff,
    )
  ) {
    reasons.push("STALE_PENDING");
  }
  return reasons;
}

export async function getOpsListData(filters: OpsListFilters = {}) {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - 30 * 60_000);
  const { startUtc, endExclusiveUtc } = istDateRangeToUtc(
    filters.from,
    filters.to,
  );
  const pageSize = Math.min(
    Math.max(filters.pageSize ?? OPS_DEFAULT_PAGE_SIZE, 1),
    100,
  );
  const page = Math.max(filters.page ?? 1, 1);

  const baseWhere: Prisma.ConversationWhereInput = {
    ...(filters.status ? { state: filters.status } : {}),
    ...(filters.language ? { language: filters.language } : {}),
    ...(filters.q
      ? { awb: { contains: filters.q.trim(), mode: "insensitive" } }
      : {}),
    ...(filters.brand || filters.reason || startUtc || endExclusiveUtc
      ? {
          shipment: {
            ...(filters.brand ? { brand: filters.brand } : {}),
            ...(filters.reason ? { reasonCode: filters.reason } : {}),
            ...(startUtc || endExclusiveUtc
              ? {
                  createdAt: {
                    ...(startUtc ? { gte: startUtc } : {}),
                    ...(endExclusiveUtc ? { lt: endExclusiveUtc } : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
  };

  const needsAttentionWhere = buildNeedsAttentionWhere(staleCutoff);
  const listWhere: Prisma.ConversationWhereInput = filters.needsAttention
    ? { AND: [baseWhere, needsAttentionWhere] }
    : baseWhere;

  const [
    metrics,
    totalCount,
    needsAttentionCount,
    rawConvs,
    distinctBrands,
    distinctReasons,
  ] = await Promise.all([
    getOpsMetricsSql(prisma, {
      brand: filters.brand,
      from: filters.from,
      to: filters.to,
    }),
    prisma.conversation.count({ where: listWhere }),
    prisma.conversation.count({
      where: { AND: [baseWhere, needsAttentionWhere] },
    }),
    prisma.conversation.findMany({
      where: listWhere,
      orderBy: { updatedAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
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

  const items: OpsListItem[] = rawConvs.map((c) => {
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
      needsYouReasons: getNeedsYouReasons(c, staleCutoff),
    };
  });

  return {
    items,
    totalCount,
    page,
    pageSize,
    needsAttentionCount,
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
