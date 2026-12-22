"use client";

import { useEffect, useRef, useState } from "react";

export interface ChatMessage {
  id: string;
  direction: "IN" | "OUT";
  author: "CUSTOMER" | "AGENT" | "OPS";
  text: string;
  createdAt: string;
}

interface ChatData {
  id: string;
  state: string;
  mode: "AGENT" | "HUMAN";
  language: string | null;
  shipment: {
    awb: string;
    brand: string;
    status: string;
    reasonCode: string;
  };
  messages: ChatMessage[];
}

export default function ChatClient({
  conversationId,
  initialData,
}: {
  conversationId: string;
  initialData: ChatData;
}) {
  const [data, setData] = useState<ChatData>(initialData);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [data.messages.length]);

  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/chat/${encodeURIComponent(conversationId)}`);
        if (res.ok) {
          const fresh = (await res.json()) as ChatData;
          setData(fresh);
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [conversationId]);

  const isDisabled =
    sending || data.state === "OPTED_OUT" || data.state === "CLOSED";

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isDisabled) return;

    setSending(true);
    setError(null);

    const optimisticMsg: ChatMessage = {
      id: `temp_${Date.now()}`,
      direction: "IN",
      author: "CUSTOMER",
      text: trimmed,
      createdAt: new Date().toISOString(),
    };
    setData((prev) => ({
      ...prev,
      messages: [...prev.messages, optimisticMsg],
    }));
    setInput("");

    try {
      const res = await fetch(`/api/chat/${encodeURIComponent(conversationId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: trimmed }),
      });

      if (!res.ok) {
        setError("Could not send message. Please try again.");
      } else {
        const refreshed = await fetch(
          `/api/chat/${encodeURIComponent(conversationId)}`,
        );
        if (refreshed.ok) {
          setData((await refreshed.json()) as ChatData);
        }
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#efeae2] flex items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md h-screen sm:h-[85vh] bg-[#efeae2] sm:rounded-2xl shadow-xl flex flex-col overflow-hidden border border-black/10">
        {/* WhatsApp-style Header */}
        <header className="bg-[#075e54] text-white px-4 py-3 flex items-center justify-between shrink-0">
          <div>
            <h1 className="font-semibold text-base leading-tight">
              {data.shipment.brand} Delivery Support
            </h1>
            <p className="text-xs text-emerald-100/90">
              AWB {data.shipment.awb} · {data.state}
            </p>
          </div>
          <span className="text-[11px] uppercase tracking-wider bg-white/15 px-2 py-0.5 rounded-full">
            {data.language ?? "en"}
          </span>
        </header>

        {/* Messages */}
        <main className="flex-1 overflow-y-auto px-3 py-4 space-y-2.5">
          {data.messages.map((msg) => {
            const isCustomer = msg.direction === "IN";
            return (
              <div
                key={msg.id}
                className={`flex ${isCustomer ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[82%] rounded-xl px-3 py-2 text-sm shadow-sm whitespace-pre-wrap break-words ${
                    isCustomer
                      ? "bg-[#d9fdd3] text-gray-900 rounded-tr-none"
                      : "bg-white text-gray-900 rounded-tl-none"
                  }`}
                >
                  {msg.author === "OPS" && (
                    <div className="text-[10px] font-semibold text-emerald-700 mb-0.5">
                      Support Agent
                    </div>
                  )}
                  <p>{msg.text}</p>
                  <div className="text-[10px] text-gray-500 text-right mt-1">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </div>
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </main>

        {/* Error banner */}
        {error && (
          <div className="bg-red-50 text-red-700 text-xs px-3 py-1.5 border-t border-red-200">
            {error}
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={handleSend}
          className="bg-[#f0f2f5] px-3 py-2.5 flex items-center gap-2 shrink-0 border-t border-black/5"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={isDisabled}
            placeholder={
              data.state === "OPTED_OUT"
                ? "You have opted out of messages."
                : data.state === "CLOSED"
                  ? "This chat is closed."
                  : "Type a message..."
            }
            className="flex-1 bg-white text-gray-900 rounded-full px-4 py-2 text-sm outline-none border border-gray-200 focus:border-[#075e54] disabled:bg-gray-100 disabled:text-gray-400"
          />
          <button
            type="submit"
            disabled={isDisabled || !input.trim()}
            className="bg-[#075e54] text-white rounded-full px-4 py-2 text-sm font-medium hover:bg-[#064e46] disabled:opacity-50 cursor-pointer"
          >
            {sending ? "..." : "Send"}
          </button>
        </form>
      </div>
    </div>
  );
}
