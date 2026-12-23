"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatDateTime } from "@/lib/format-time";
import { formatReasonCode, getStatusChipClass } from "@/lib/ops/format";
import type { OpsListItem, OpsMetrics } from "@/lib/ops/queries";

interface OpsListClientProps {
  username: string;
  initialItems: OpsListItem[];
  initialTotalCount: number;
  initialPage: number;
  initialPageSize: number;
  initialNeedsAttentionCount: number;
  initialMetrics: OpsMetrics;
  filterOptions: {
    brands: string[];
    reasons: string[];
  };
}

const STATUS_OPTIONS = [
  "",
  "HANDED_TO_OPS",
  "OPENED",
  "COLLECTING",
  "CONFIRMING",
  "DONE",
  "CLOSED",
  "OPTED_OUT",
  "INIT",
];

const LANGUAGE_OPTIONS = ["", "en", "hinglish", "hi", "ta"];

const BADGE_LABELS: Record<
  OpsListItem["needsYouReasons"][number],
  { label: string; cls: string }
> = {
  HANDED_TO_OPS: {
    label: "Handed to Ops",
    cls: "bg-amber-100 text-amber-900 border-amber-300",
  },
  ABUSIVE: {
    label: "Abusive",
    cls: "bg-rose-100 text-rose-900 border-rose-300",
  },
  FAILED_WRITE: {
    label: "Failed Write",
    cls: "bg-red-100 text-red-900 border-red-300",
  },
  STALE_PENDING: {
    label: "Pending >30m",
    cls: "bg-orange-100 text-orange-900 border-orange-300",
  },
};

export default function OpsListClient({
  username,
  initialItems,
  initialTotalCount,
  initialPage,
  initialPageSize,
  initialNeedsAttentionCount,
  initialMetrics,
  filterOptions,
}: OpsListClientProps) {
  const router = useRouter();
  const [items, setItems] = useState<OpsListItem[]>(initialItems);
  const [totalCount, setTotalCount] = useState<number>(initialTotalCount);
  const [page, setPage] = useState<number>(initialPage);
  const [pageSize] = useState<number>(initialPageSize);
  const [needsAttentionCount, setNeedsAttentionCount] = useState<number>(
    initialNeedsAttentionCount,
  );
  const [metrics, setMetrics] = useState<OpsMetrics>(initialMetrics);
  const [status, setStatus] = useState("");
  const [reason, setReason] = useState("");
  const [brand, setBrand] = useState("");
  const [language, setLanguage] = useState("");
  const [needsAttention, setNeedsAttention] = useState(false);
  const [q, setQ] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [tabHidden, setTabHidden] = useState(false);

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const fetchList = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (status) params.set("status", status);
      if (reason) params.set("reason", reason);
      if (brand) params.set("brand", brand);
      if (language) params.set("language", language);
      if (needsAttention) params.set("needsAttention", "true");
      if (q.trim()) params.set("q", q.trim());
      if (fromDate) params.set("from", fromDate);
      if (toDate) params.set("to", toDate);
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));

      const res = await fetch(`/api/ops/conversations?${params.toString()}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        router.push("/ops/login");
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as {
        items: OpsListItem[];
        totalCount: number;
        needsAttentionCount: number;
        metrics: OpsMetrics;
      };
      setItems(data.items);
      setTotalCount(data.totalCount);
      setNeedsAttentionCount(data.needsAttentionCount);
      setMetrics(data.metrics);
    } finally {
      setRefreshing(false);
    }
  }, [
    status,
    reason,
    brand,
    language,
    needsAttention,
    q,
    fromDate,
    toDate,
    page,
    pageSize,
    router,
  ]);

  useEffect(() => {
    const initTimer = setTimeout(() => {
      if (document.visibilityState !== "hidden") {
        setRefreshing(true);
        void fetchList();
      } else {
        setTabHidden(true);
      }
    }, 0);

    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      setRefreshing(true);
      void fetchList();
    }, 20_000);

    const onVisibilityChange = () => {
      const hidden = document.visibilityState === "hidden";
      setTabHidden(hidden);
      if (!hidden) {
        setRefreshing(true);
        void fetchList();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearTimeout(initTimer);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [fetchList]);

  async function handleLogout() {
    await fetch("/api/ops/logout", { method: "POST" });
    router.push("/ops/login");
    router.refresh();
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-white border-b border-slate-200 px-5 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-base font-semibold tracking-tight">
            Dellivery NDR Rescue — Ops Console
          </h1>
          <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
            {refreshing
              ? "Refreshing..."
              : tabHidden
                ? "Paused (tab hidden)"
                : "Live (20s)"}
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <Link
            href="/ops/brands"
            className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-medium"
          >
            Brand Settings
          </Link>
          <span className="text-slate-600">
            Signed in as <strong className="text-slate-900">{username}</strong>
          </span>
          <button
            type="button"
            onClick={handleLogout}
            className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700"
          >
            Logout
          </button>
        </div>
      </header>

      <main className="max-w-[1400px] mx-auto px-5 py-4 space-y-4">
        {/* Metrics bar (SQL-computed, filtered by Brand & IST Date Range) */}
        <section className="bg-white border border-slate-200 rounded p-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div>
              <div className="text-[11px] text-slate-500 uppercase font-medium">
                Funnel (NDRs → Resolved)
              </div>
              <div className="font-semibold text-sm mt-0.5">
                {metrics.ndrsReceived} NDRs · {metrics.contacted} contacted ·{" "}
                {metrics.replied} replied · {metrics.resolved} resolved
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Not contacted yet (INIT): {metrics.notContactedYet}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 uppercase font-medium">
                Rescued
              </div>
              <div className="font-semibold text-sm mt-0.5">
                {metrics.rescuedCount} ({metrics.rescuedPctAll}% of all NDRs ·{" "}
                {metrics.rescuedPctContacted}% of contacted)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Brief goal: RTO rate 31% → &lt; 24%
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 uppercase font-medium">
                Re-attempt Success
              </div>
              <div className="font-medium text-xs text-slate-700 mt-1">
                {metrics.reattemptSuccessNote}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Target: &gt; 70%
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 uppercase font-medium">
                RTO / Ops / Opt-out
              </div>
              <div className="font-semibold text-sm mt-0.5">
                {metrics.rtoConfirmed} RTO · {metrics.handedToOps} ops ·{" "}
                {metrics.optedOut} opt-out
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Outbox: {metrics.outboxPending} pending /{" "}
                <span
                  className={
                    metrics.outboxFailed > 0 ? "text-red-700 font-semibold" : ""
                  }
                >
                  {metrics.outboxFailed} failed
                </span>
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 uppercase font-medium">
                Median Resolve &amp; 1st Contact
              </div>
              <div className="font-semibold text-sm mt-0.5">
                {metrics.medianResolveMin !== null
                  ? `${metrics.medianResolveMin.toFixed(1)} min`
                  : "n/a"}{" "}
                <span className="text-xs font-normal text-slate-600">
                  (Target: &lt; 2h)
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                New NDRs since go-live ({metrics.newNdrsContacted} contacted):{" "}
                {metrics.medianContactMin !== null
                  ? `${metrics.medianContactMin.toFixed(1)} min`
                  : "n/a"}{" "}
                · {metrics.contactedWithin30mPct}% &le; 30m (Target: &lt; 30m)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Backlog at go-live: {metrics.backlogCount} ({metrics.backlogContacted}{" "}
                contacted, median{" "}
                {metrics.backlogMedianContactMin !== null
                  ? `${metrics.backlogMedianContactMin.toFixed(1)} min`
                  : "n/a"}
                )
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 uppercase font-medium">
                LLM Cost &amp; ₹ / Rescue
              </div>
              <div className="font-semibold text-sm mt-0.5">
                {metrics.llmCalls} calls · ₹{metrics.llmCostInr.toFixed(4)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {metrics.inrPerRescue !== null
                  ? `₹${metrics.inrPerRescue.toFixed(4)} / rescue`
                  : "₹0.00 / rescue (0 rescues)"}{" "}
                · Target: &lt; ₹10
              </div>
            </div>
          </div>
        </section>

        {/* Filters */}
        <section className="bg-white border border-slate-200 rounded p-3 flex flex-wrap items-center gap-2.5 text-xs">
          <button
            type="button"
            onClick={() => {
              setNeedsAttention((v) => !v);
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded font-medium border ${
              needsAttention
                ? "bg-amber-600 text-white border-amber-700"
                : "bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100"
            }`}
          >
            {needsAttention
              ? `✓ Needs Attention Only (${needsAttentionCount})`
              : `Needs Attention (${needsAttentionCount})`}
          </button>

          <input
            type="text"
            placeholder="Search AWB..."
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            className="border border-slate-300 rounded px-2.5 py-1.5 text-xs w-40 bg-white text-slate-900"
          />

          <label className="flex items-center gap-1 text-slate-600">
            <span>From (IST)</span>
            <input
              type="date"
              aria-label="From date (IST)"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              className="border border-slate-300 rounded px-2 py-1 text-xs bg-white text-slate-900"
            />
          </label>

          <label className="flex items-center gap-1 text-slate-600">
            <span>To (IST)</span>
            <input
              type="date"
              aria-label="To date (IST)"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              className="border border-slate-300 rounded px-2 py-1 text-xs bg-white text-slate-900"
            />
          </label>

          <select
            aria-label="Status filter"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="border border-slate-300 rounded px-2 py-1.5 text-xs bg-white text-slate-900"
          >
            {STATUS_OPTIONS.map((s) => (
              <option key={s || "all"} value={s} className="bg-white text-slate-900">
                {s ? `Status: ${s}` : "All Statuses"}
              </option>
            ))}
          </select>

          <select
            aria-label="Reason filter"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setPage(1);
            }}
            className="border border-slate-300 rounded px-2 py-1.5 text-xs bg-white text-slate-900"
          >
            <option value="" className="bg-white text-slate-900">All Reasons</option>
            {filterOptions.reasons.map((r) => (
              <option key={r} value={r} className="bg-white text-slate-900">
                {formatReasonCode(r)}
              </option>
            ))}
          </select>

          <select
            aria-label="Brand filter"
            value={brand}
            onChange={(e) => {
              setBrand(e.target.value);
              setPage(1);
            }}
            className="border border-slate-300 rounded px-2 py-1.5 text-xs bg-white text-slate-900"
          >
            <option value="" className="bg-white text-slate-900">All Brands</option>
            {filterOptions.brands.map((b) => (
              <option key={b} value={b} className="bg-white text-slate-900">
                {b}
              </option>
            ))}
          </select>

          <select
            aria-label="Language filter"
            value={language}
            onChange={(e) => {
              setLanguage(e.target.value);
              setPage(1);
            }}
            className="border border-slate-300 rounded px-2 py-1.5 text-xs bg-white text-slate-900"
          >
            {LANGUAGE_OPTIONS.map((l) => (
              <option key={l || "all"} value={l} className="bg-white text-slate-900">
                {l ? `Lang: ${l}` : "All Languages"}
              </option>
            ))}
          </select>

          <div className="ml-auto flex items-center gap-2 text-slate-600">
            <span>
              Showing {items.length} of {totalCount} conversations
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                Prev
              </button>
              <span className="px-1.5 text-[11px] text-slate-600">
                Page {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </section>

        {/* Live table */}
        <section className="bg-white border border-slate-200 rounded overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-200 text-slate-600 uppercase text-[11px]">
                <th className="py-2 px-3">AWB</th>
                <th className="py-2 px-3">Brand</th>
                <th className="py-2 px-3">Reason</th>
                <th className="py-2 px-3">Lang</th>
                <th className="py-2 px-3">Status / Mode</th>
                <th className="py-2 px-3">Last Message (IST)</th>
                <th className="py-2 px-3">Needs You</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-slate-500">
                    No conversations match the current filters.
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr
                    key={item.id}
                    className="hover:bg-slate-50 transition-colors"
                  >
                    <td className="py-2 px-3 font-mono font-medium">
                      <Link
                        href={`/ops/${item.id}`}
                        className="text-blue-700 hover:underline"
                      >
                        {item.awb}
                      </Link>
                    </td>
                    <td className="py-2 px-3">{item.brand}</td>
                    <td className="py-2 px-3 text-slate-700">
                      {formatReasonCode(item.reasonCode)}
                    </td>
                    <td className="py-2 px-3 text-slate-600">
                      {item.language ? (
                        <span className="uppercase">{item.language}</span>
                      ) : (
                        <span className="text-slate-400 italic">auto</span>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded border font-medium ${getStatusChipClass(item.state)}`}
                      >
                        {item.state}
                      </span>
                      {item.mode === "HUMAN" && (
                        <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 border border-indigo-200 font-medium">
                          HUMAN
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-slate-600 font-mono">
                      {item.lastMessageAt
                        ? formatDateTime(item.lastMessageAt)
                        : "-"}
                    </td>
                    <td className="py-2 px-3">
                      <div className="flex flex-wrap gap-1">
                        {item.needsYouReasons.map((r) => {
                          const badge = BADGE_LABELS[r];
                          return (
                            <span
                              key={r}
                              className={`px-1.5 py-0.5 rounded border text-[11px] font-medium ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      </main>
    </div>
  );
}
