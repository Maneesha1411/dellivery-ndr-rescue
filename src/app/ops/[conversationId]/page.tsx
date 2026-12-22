import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { getOpsSession } from "@/lib/ops/auth";
import { getOpsConversationDetail } from "@/lib/ops/queries";
import OpsDetailClient from "./OpsDetailClient";

async function OpsDetailLoader({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  await connection();
  const session = await getOpsSession();
  if (!session) {
    redirect("/ops/login");
  }

  const { conversationId } = await params;
  const detail = await getOpsConversationDetail(conversationId);
  if (!detail) {
    notFound();
  }

  return <OpsDetailClient username={session.username} initialDetail={detail} />;
}

export default function OpsDetailPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
          Loading conversation...
        </div>
      }
    >
      <OpsDetailLoader params={params} />
    </Suspense>
  );
}
