import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { getOpsSession } from "@/lib/ops/auth";
import { getOpsListData } from "@/lib/ops/queries";
import OpsListClient from "./OpsListClient";

async function OpsListLoader() {
  await connection();
  const session = await getOpsSession();
  if (!session) {
    redirect("/ops/login");
  }

  const data = await getOpsListData();
  return (
    <OpsListClient
      username={session.username}
      initialItems={data.items}
      initialTotalCount={data.totalCount}
      initialPage={data.page}
      initialPageSize={data.pageSize}
      initialNeedsAttentionCount={data.needsAttentionCount}
      initialMetrics={data.metrics}
      filterOptions={data.filterOptions}
    />
  );
}

export default function OpsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
          Loading Ops Console...
        </div>
      }
    >
      <OpsListLoader />
    </Suspense>
  );
}
