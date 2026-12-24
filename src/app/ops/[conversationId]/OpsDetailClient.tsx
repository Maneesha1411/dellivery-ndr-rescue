"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatDateTime, formatTime } from "@/lib/format-time";
import { formatReasonCode, getStatusChipClass } from "@/lib/ops/format";

interface DetailData {
  id: string;
  awb: string;
  state: string;
  mode: "AGENT" | "HUMAN";
  optedOut: boolean;
  supportContact: string;
  allowedOutcomes: Array<"reattempt" | "address" | "prepaid" | "rto">;
  language: string | null;
  outcome: string | null;
  closeReason: string | null;
  openedAt: string | null;
  reminderSentAt: string | null;
  lastCustomerAt: string | null;
  resolvedAt: string | null;
  shipment: {
    awb: string;
    brand: string;
    reasonCode: string;
    paymentMode: string;
    codAmount: number;
    city: string;
    pincode: string;
    attemptNo: number;
    attemptedAt: string;
    status: string;
    maskedPhone: string;
    maskedAddress: string;
    maskedCustomerName: string;
  };
  messages: Array<{
    id: string;
    direction: "IN" | "OUT";
    author: "CUSTOMER" | "AGENT" | "OPS";
    text: string;
    createdAt: string;
  }>;
  timelineEvents: Array<{
    id: string;
    type: string;
    data: unknown;
    at: string;
  }>;
  outboxActions: Array<{
    id: string;
    action: string;
    payload: unknown;
    status: string;
    attempts: number;
    lastError: string | null;
    doneAt: string | null;
    createdAt: string;
  }>;
}

function getDefaultTomorrowIst(): string {
  const istNow = Date.now() + 5.5 * 60 * 60 * 1000 + 24 * 60 * 60 * 1000;
  const d = new Date(istNow);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default function OpsDetailClient({
  username,
  initialDetail,
}: {
  username: string;
  initialDetail: DetailData;
}) {
  const router = useRouter();
  const [detail, setDetail] = useState<DetailData>(initialDetail);
  const [revealedPii, setRevealedPii] = useState<{
    conversationId: string;
    phone: string;
    addressLine1: string;
    customerName: string;
  } | null>(null);
  const [opsText, setOpsText] = useState("");
  const [reattemptDate, setReattemptDate] = useState(getDefaultTomorrowIst);
  const [reattemptSlot, setReattemptSlot] = useState<
    "morning" | "afternoon" | "evening"
  >("morning");
  const [rtoReason, setRtoReason] = useState("OPS_MANUAL_RTO");
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const confirmedOutbox = detail.outboxActions.find(
    (o) =>
      o.status === "DONE" &&
      ["reattempt", "address", "payment-mode", "rto"].includes(o.action),
  );
  const confirmedOutcomeLabel = confirmedOutbox
    ? confirmedOutbox.action === "payment-mode"
      ? "prepaid"
      : confirmedOutbox.action
    : null;
  const manualDisabled =
    detail.optedOut || busy || Boolean(confirmedOutcomeLabel);

  const activeRevealedPii =
    revealedPii?.conversationId === detail.id ? revealedPii : null;

  const reloadDetail = useCallback(async () => {
    const res = await fetch(`/api/ops/conversations/${detail.id}`, {
      cache: "no-store",
    });
    if (res.status === 401) {
      router.push("/ops/login");
      return;
    }
    if (res.ok) {
      setDetail((await res.json()) as DetailData);
    }
  }, [detail.id, router]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void reloadDetail();
    }, 20_000);
    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") {
        void reloadDetail();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [reloadDetail]);

  async function handleTakeover(action: "takeover" | "handback") {
    setBusy(true);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/ops/conversations/${detail.id}/takeover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        await reloadDetail();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSendOpsMessage(e: React.FormEvent) {
    e.preventDefault();
    const text = opsText.trim();
    if (!text) return;
    setBusy(true);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/ops/conversations/${detail.id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (res.ok) {
        setOpsText("");
        await reloadDetail();
      } else {
        const err = (await res.json()) as { error?: string };
        setActionBanner(err.error ?? "Failed to send message");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRevealPii() {
    setBusy(true);
    try {
      const res = await fetch(`/api/ops/conversations/${detail.id}/reveal`, {
        method: "POST",
      });
      if (res.ok) {
        const pii = (await res.json()) as {
          phone: string;
          addressLine1: string;
          customerName: string;
        };
        setRevealedPii({
          conversationId: detail.id,
          ...pii,
        });
        await reloadDetail();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleManualAction(
    payload:
      | { action: "reattempt"; date: string; slot: "morning" | "afternoon" | "evening" }
      | { action: "rto"; reason: string },
  ) {
    setBusy(true);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/ops/conversations/${detail.id}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        status?: string;
        error?: string;
      };
      if (!res.ok) {
        setActionBanner(data.error ?? "Action failed");
      } else {
        setActionBanner(
          `Action ${payload.action} -> ${data.status ?? "submitted"}${data.error ? ` (${data.error})` : ""}`,
        );
      }
      await reloadDetail();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-white border-b border-slate-200 px-5 py-3 flex items-center justify-between text-xs">
        <div className="flex items-center gap-3">
          <Link
            href="/ops"
            className="text-blue-700 hover:underline font-medium"
          >
            ← Back to Live List
          </Link>
          <span className="text-slate-300">|</span>
          <span className="font-mono font-semibold text-sm">{detail.awb}</span>
          <span
            className={`px-2 py-0.5 rounded border font-medium ${getStatusChipClass(detail.state)}`}
          >
            {detail.state}
          </span>
          <span
            className={`px-2 py-0.5 rounded border font-medium ${
              detail.mode === "HUMAN"
                ? "bg-indigo-100 text-indigo-900 border-indigo-200"
                : "bg-emerald-50 text-emerald-800 border-emerald-200"
            }`}
          >
            Mode: {detail.mode}
          </span>
        </div>
        <div className="text-slate-600">
          Ops: <strong className="text-slate-900">{username}</strong>
        </div>
      </header>

      <main className="max-w-[1400px] mx-auto px-5 py-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left column: Chat + Takeover */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded flex flex-col h-[calc(100vh-110px)]">
          <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
            <div className="text-xs font-semibold text-slate-700">
              Conversation ({detail.language ?? "auto"})
            </div>
            <div className="flex items-center gap-2">
              {detail.optedOut ? (
                <span className="px-2.5 py-1 rounded text-xs font-medium bg-rose-100 text-rose-900 border border-rose-200">
                  Customer opted out - no messages
                </span>
              ) : detail.mode === "AGENT" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleTakeover("takeover")}
                  className="px-3 py-1 rounded text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  Take over
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleTakeover("handback")}
                  className="px-3 py-1 rounded text-xs font-medium bg-slate-800 text-white hover:bg-slate-900 disabled:opacity-50"
                >
                  Hand back to Agent
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-slate-50/50">
            {detail.messages.map((m) => {
              const isCustomer = m.direction === "IN";
              return (
                <div
                  key={m.id}
                  className={`flex flex-col ${
                    isCustomer ? "items-start" : "items-end"
                  }`}
                >
                  <div
                    className={`max-w-[85%] rounded-lg px-3 py-2 text-xs border ${
                      isCustomer
                        ? "bg-white border-slate-200 text-slate-900"
                        : m.author === "OPS"
                          ? "bg-indigo-50 border-indigo-200 text-indigo-950"
                          : "bg-emerald-50 border-emerald-200 text-emerald-950"
                    }`}
                  >
                    <div className="text-[10px] font-semibold uppercase tracking-wide opacity-70 mb-0.5">
                      {m.author} · {formatTime(m.createdAt)} IST
                    </div>
                    <div className="whitespace-pre-wrap">{m.text}</div>
                  </div>
                </div>
              );
            })}
          </div>

          <form
            onSubmit={handleSendOpsMessage}
            className="p-3 border-t border-slate-200 bg-white flex gap-2"
          >
            <input
              type="text"
              disabled={detail.optedOut || detail.mode !== "HUMAN" || busy}
              placeholder={
                detail.optedOut
                  ? "Customer opted out - no messages"
                  : detail.mode === "HUMAN"
                    ? "Type an OPS reply..."
                    : 'Click "Take over" to reply as OPS'
              }
              value={opsText}
              onChange={(e) => setOpsText(e.target.value)}
              className="flex-1 border border-slate-300 rounded px-3 py-1.5 text-xs disabled:bg-slate-100"
            />
            <button
              type="submit"
              disabled={
                detail.optedOut ||
                detail.mode !== "HUMAN" ||
                busy ||
                !opsText.trim()
              }
              className="px-3.5 py-1.5 rounded text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Send
            </button>
          </form>
        </section>

        {/* Right column: Shipment Details, Manual Actions, Outbox, Timeline */}
        <section className="lg:col-span-6 space-y-4 overflow-y-auto lg:h-[calc(100vh-110px)] pr-1">
          {actionBanner && (
            <div className="text-xs px-3 py-2 rounded bg-blue-50 border border-blue-200 text-blue-900">
              {actionBanner}
            </div>
          )}

          {/* Shipment Details */}
          <div className="bg-white border border-slate-200 rounded p-4 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-slate-900">Shipment Details</h2>
              {!revealedPii && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRevealPii}
                  className="px-2.5 py-1 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 font-medium"
                >
                  Reveal PII (logged)
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-y-1.5 gap-x-4 pt-1">
              <div>
                <span className="text-slate-500">Brand:</span>{" "}
                <strong>{detail.shipment.brand}</strong>
              </div>
              <div>
                <span className="text-slate-500">Reason:</span>{" "}
                <strong>{formatReasonCode(detail.shipment.reasonCode)}</strong>
              </div>
              <div>
                <span className="text-slate-500">Payment:</span>{" "}
                {detail.shipment.paymentMode} (₹{detail.shipment.codAmount})
              </div>
              <div>
                <span className="text-slate-500">Attempt:</span> #
                {detail.shipment.attemptNo} (
                {formatDateTime(detail.shipment.attemptedAt)} IST)
              </div>
              <div>
                <span className="text-slate-500">City / Pin:</span>{" "}
                {detail.shipment.city} — {detail.shipment.pincode}
              </div>
              <div>
                <span className="text-slate-500">Shipment Status:</span>{" "}
                {detail.shipment.status}
              </div>
              <div>
                <span className="text-slate-500">Customer:</span>{" "}
                {activeRevealedPii
                  ? activeRevealedPii.customerName
                  : detail.shipment.maskedCustomerName}
              </div>
              <div>
                <span className="text-slate-500">Phone:</span>{" "}
                <span className="font-mono">
                  {activeRevealedPii
                    ? activeRevealedPii.phone
                    : detail.shipment.maskedPhone}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-slate-500">Address:</span>{" "}
                {activeRevealedPii
                  ? activeRevealedPii.addressLine1
                  : detail.shipment.maskedAddress}
              </div>
              <div className="col-span-2">
                <span className="text-slate-500">Brand Support Contact:</span>{" "}
                {detail.supportContact}
              </div>
            </div>
          </div>

          {/* Manual Actions (via Outbox) */}
          <div className="bg-white border border-slate-200 rounded p-4 text-xs space-y-3">
            <h2 className="font-semibold text-slate-900">
              Manual Actions (via Outbox)
            </h2>

            {detail.optedOut && (
              <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded px-2.5 py-1.5">
                Customer opted out - no messages or manual actions allowed.
              </p>
            )}

            {confirmedOutcomeLabel && (
              <p className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1.5">
                Outcome already confirmed: {confirmedOutcomeLabel}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                disabled={manualDisabled}
                value={reattemptDate}
                onChange={(e) => setReattemptDate(e.target.value)}
                className="border border-slate-300 rounded px-2 py-1 text-xs disabled:bg-slate-100"
              />
              <select
                disabled={manualDisabled}
                value={reattemptSlot}
                onChange={(e) =>
                  setReattemptSlot(
                    e.target.value as "morning" | "afternoon" | "evening",
                  )
                }
                className="border border-slate-300 rounded px-2 py-1 text-xs bg-white disabled:bg-slate-100"
              >
                <option value="morning">morning</option>
                <option value="afternoon">afternoon</option>
                <option value="evening">evening</option>
              </select>
              <button
                type="button"
                disabled={
                  manualDisabled ||
                  !detail.allowedOutcomes.includes("reattempt")
                }
                onClick={() =>
                  handleManualAction({
                    action: "reattempt",
                    date: reattemptDate,
                    slot: reattemptSlot,
                  })
                }
                className="px-3 py-1 rounded bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 font-medium"
              >
                Book Re-attempt
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
              <input
                type="text"
                disabled={
                  manualDisabled || !detail.allowedOutcomes.includes("rto")
                }
                value={rtoReason}
                onChange={(e) => setRtoReason(e.target.value)}
                placeholder="RTO reason"
                className="border border-slate-300 rounded px-2 py-1 text-xs flex-1 disabled:bg-slate-100"
              />
              <button
                type="button"
                disabled={
                  manualDisabled || !detail.allowedOutcomes.includes("rto")
                }
                onClick={() =>
                  handleManualAction({ action: "rto", reason: rtoReason })
                }
                className="px-3 py-1 rounded bg-rose-700 text-white hover:bg-rose-800 disabled:opacity-50 font-medium"
              >
                Mark RTO
              </button>
              {!detail.allowedOutcomes.includes("rto") && (
                <span className="text-[11px] text-slate-500">
                  RTO disabled for this brand
                </span>
              )}
            </div>
          </div>

          {/* Outbox Actions */}
          <div className="bg-white border border-slate-200 rounded p-4 text-xs space-y-2">
            <h2 className="font-semibold text-slate-900">
              Outbox Actions ({detail.outboxActions.length})
            </h2>
            {detail.outboxActions.length === 0 ? (
              <p className="text-slate-500">No outbox actions yet.</p>
            ) : (
              <div className="space-y-1.5">
                {detail.outboxActions.map((o) => (
                  <div
                    key={o.id}
                    className="border border-slate-200 rounded p-2 bg-slate-50 flex items-start justify-between gap-2"
                  >
                    <div>
                      <span className="font-semibold">{o.action}</span> ·{" "}
                      <span
                        className={
                          o.status === "DONE"
                            ? "text-emerald-700 font-medium"
                            : o.status === "FAILED"
                              ? "text-red-700 font-medium"
                              : "text-amber-700 font-medium"
                        }
                      >
                        {o.status}
                      </span>{" "}
                      (attempts: {o.attempts})
                      <div className="font-mono text-[11px] text-slate-600 mt-0.5">
                        {JSON.stringify(o.payload)}
                      </div>
                      {o.lastError && (
                        <div className="text-red-700 text-[11px] mt-0.5">
                          {o.lastError}
                        </div>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono whitespace-nowrap">
                      {formatDateTime(o.createdAt)} IST
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Full Timeline */}
          <div className="bg-white border border-slate-200 rounded p-4 text-xs space-y-2">
            <h2 className="font-semibold text-slate-900">
              Full Timeline ({detail.timelineEvents.length})
            </h2>
            <div className="space-y-1.5">
              {detail.timelineEvents.map((t) => (
                <div
                  key={t.id}
                  className="border-l-2 border-slate-300 pl-2.5 py-0.5 flex items-start justify-between gap-2"
                >
                  <div>
                    <span className="font-semibold text-slate-800">
                      {t.type}
                    </span>
                    <div className="font-mono text-[11px] text-slate-600">
                      {JSON.stringify(t.data)}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono whitespace-nowrap">
                    {formatDateTime(t.at)} IST
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
