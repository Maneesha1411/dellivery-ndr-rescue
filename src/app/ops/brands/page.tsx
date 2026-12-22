import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { getAllBrandConfigs } from "@/config/brands";
import { getOpsSession } from "@/lib/ops/auth";

async function BrandSettingsLoader() {
  await connection();
  const session = await getOpsSession();
  if (!session) {
    redirect("/ops/login");
  }

  const brands = getAllBrandConfigs();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-white border-b border-slate-200 px-5 py-3 flex items-center justify-between text-xs">
        <div className="flex items-center gap-3">
          <Link href="/ops" className="text-blue-700 hover:underline font-medium">
            ← Back to Live List
          </Link>
          <span className="text-slate-300">|</span>
          <h1 className="text-base font-semibold tracking-tight">
            Brand Settings (Read-only)
          </h1>
        </div>
        <div className="text-slate-600">
          Ops: <strong className="text-slate-900">{session.username}</strong>
        </div>
      </header>

      <main className="max-w-[1200px] mx-auto px-5 py-4">
        <div className="bg-white border border-slate-200 rounded overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-200 text-slate-600 uppercase text-[11px]">
                <th className="py-2 px-3">Brand Key</th>
                <th className="py-2 px-3">Display Name</th>
                <th className="py-2 px-3">Support Contact</th>
                <th className="py-2 px-3">Allowed Outcomes</th>
                <th className="py-2 px-3">Max Reattempt Days</th>
                <th className="py-2 px-3">Reminder / Handoff (min)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {brands.map(({ key, config }) => (
                <tr key={key} className="hover:bg-slate-50">
                  <td className="py-2 px-3 font-mono font-medium">{key}</td>
                  <td className="py-2 px-3">{config.displayName}</td>
                  <td className="py-2 px-3 text-slate-700">
                    {config.supportContact}
                  </td>
                  <td className="py-2 px-3">
                    <div className="flex flex-wrap gap-1">
                      {config.allowedOutcomes.map((o) => (
                        <span
                          key={o}
                          className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-medium"
                        >
                          {o}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="py-2 px-3 font-mono">
                    {config.maxReattemptDays}
                  </td>
                  <td className="py-2 px-3 font-mono text-slate-600">
                    {config.reminderAfterMin ?? "env (30)"} /{" "}
                    {config.handoffAfterMin ?? "env (120)"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  );
}

export default function OpsBrandsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
          Loading Brand Settings...
        </div>
      }
    >
      <BrandSettingsLoader />
    </Suspense>
  );
}
