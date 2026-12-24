import Link from "next/link";

const GITHUB_REPO_URL = "https://github.com/Maneesha1411/dellivery-ndr-rescue";
const README_URL = `${GITHUB_REPO_URL}/blob/main/README.md`;
const ARCHITECTURE_URL = `${GITHUB_REPO_URL}/blob/main/ARCHITECTURE.md`;

export default function Home() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200 px-6 py-4">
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

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg p-8 shadow-sm space-y-6">
          <div className="space-y-3">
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

          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/ops"
              className="inline-flex items-center justify-center px-4 py-2 rounded text-sm font-medium bg-slate-900 text-white hover:bg-slate-800 transition-colors"
            >
              Open ops console
            </Link>
          </div>

          <section className="border-t border-slate-200 pt-5 space-y-2">
            <h2 className="text-sm font-semibold text-slate-900">
              How to test
            </h2>
            <p className="text-xs leading-relaxed text-slate-600">
              Customer chats are started through the eval API{" "}
              <code className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-slate-800">
                POST /api/eval/conversations
              </code>{" "}
              (when{" "}
              <code className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-slate-800">
                EVAL_HOOKS_ENABLED=true
              </code>
              ) and can then be continued via{" "}
              <code className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-slate-800">
                POST /api/eval/conversations/&#123;id&#125;/messages
              </code>{" "}
              or in the web chat UI. See the{" "}
              <a
                href={README_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-700 hover:underline font-medium"
              >
                README
              </a>{" "}
              for exact request and response shapes.
            </p>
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
