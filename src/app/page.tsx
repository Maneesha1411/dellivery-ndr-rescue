import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Dellivery NDR Rescue",
  description:
    "Automated multilingual NDR resolution agent and ops console for Dellivery shipments.",
};

const GITHUB_REPO_URL = "https://github.com/Maneesha1411/dellivery-ndr-rescue";
const README_URL = `${GITHUB_REPO_URL}/blob/main/README.md`;
const ARCHITECTURE_URL = `${GITHUB_REPO_URL}/blob/main/ARCHITECTURE.md`;

const STATS = [
  {
    value: "4 languages",
    label: "English, Hinglish, Hindi & Tamil",
  },
  {
    value: "100% hybrid accuracy",
    label: "On frozen holdout (30/30)",
  },
  {
    value: "< INR 0.003",
    label: "Per rescued shipment",
  },
  {
    value: "Exactly-once TMS writes",
    label: "Transactional outbox + idempotency",
  },
];

export default function Home() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200 px-6 py-3">
        <div className="max-w-3xl mx-auto flex items-center justify-between">
          <span className="text-base font-semibold tracking-tight text-slate-900">
            Dellivery NDR Rescue
          </span>
          <Link
            href="/ops"
            className="text-xs font-medium px-3 py-1.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
          >
            Ops Console
          </Link>
        </div>
      </header>

      <main className="px-6 py-8">
        <div className="w-full max-w-3xl mx-auto bg-white border border-slate-200 rounded-lg p-6 sm:p-7 shadow-sm space-y-5">
          <div className="space-y-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              Dellivery NDR Rescue
            </h1>
            <p className="text-sm leading-relaxed text-slate-600">
              Automated multilingual Non-Delivery Report (NDR) resolution agent
              for Dellivery shipments across English, Hinglish, Hindi, and
              Tamil. It ingests open NDRs from the TMS, guides customers through
              re-attempt scheduling, address corrections, prepaid conversions,
              or RTOs using deterministic policy rules and safe templates, and
              writes confirmed outcomes back to the TMS exactly once via a
              transactional outbox.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {STATS.map((stat) => (
              <div
                key={stat.value}
                className="rounded border border-slate-200 bg-slate-50 px-3 py-2.5"
              >
                <div className="text-xs font-semibold text-slate-900">
                  {stat.value}
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5 leading-snug">
                  {stat.label}
                </div>
              </div>
            ))}
          </div>

          <div>
            <Link
              href="/ops"
              className="inline-flex items-center justify-center px-4 py-2 rounded text-sm font-medium bg-slate-900 text-white hover:bg-slate-800 transition-colors"
            >
              Open ops console
            </Link>
          </div>

          <section className="border-t border-slate-200 pt-4 space-y-2">
            <h2 className="text-sm font-semibold text-slate-900">
              How it works
            </h2>
            <ol className="list-decimal list-inside space-y-1 text-xs leading-relaxed text-slate-600">
              <li>NDR arrives from the TMS via incremental intake.</li>
              <li>
                Agent chats with the customer in their language using rules,
                masked LLM understanding, and safe templates.
              </li>
              <li>
                Confirmed outcome is written back to the TMS once via a
                transactional outbox.
              </li>
            </ol>
          </section>

          <section className="border-t border-slate-200 pt-4 space-y-2">
            <h2 className="text-sm font-semibold text-slate-900">
              How to test
            </h2>
            <p className="text-xs text-slate-600">
              Customer chats are started through the eval API (when{" "}
              <code className="px-1 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-slate-800">
                EVAL_HOOKS_ENABLED=true
              </code>
              ). See the{" "}
              <a
                href={README_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-700 hover:underline font-medium"
              >
                README
              </a>{" "}
              for exact request and response shapes:
            </p>
            <ul className="list-disc list-inside space-y-1.5 text-xs text-slate-600">
              <li>
                <code className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-slate-800">
                  POST /api/eval/conversations
                </code>{" "}
                — start a conversation for an AWB
              </li>
              <li>
                <code className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-slate-800">
                  POST /api/eval/conversations/&#123;id&#125;/messages
                </code>{" "}
                — send a customer turn and await TMS write-back
              </li>
              <li>
                <code className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-slate-800">
                  /chat/&#123;conversationId&#125;
                </code>{" "}
                — open the web chat UI for a conversation
              </li>
            </ul>
          </section>

          <footer className="border-t border-slate-200 pt-4 flex flex-wrap items-center gap-5 text-xs text-slate-600">
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-700 hover:underline font-medium"
            >
              GitHub Repository
            </a>
            <a
              href={README_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-700 hover:underline font-medium"
            >
              README.md
            </a>
            <a
              href={ARCHITECTURE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-700 hover:underline font-medium"
            >
              ARCHITECTURE.md
            </a>
          </footer>
        </div>
      </main>
    </div>
  );
}
