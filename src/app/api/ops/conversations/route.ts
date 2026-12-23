import { NextResponse } from "next/server";
import { getOpsSession } from "@/lib/ops/auth";
import { getOpsListData } from "@/lib/ops/queries";

export async function GET(req: Request) {
  const session = await getOpsSession(req);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const status = url.searchParams.get("status") || undefined;
  const reason = url.searchParams.get("reason") || undefined;
  const brand = url.searchParams.get("brand") || undefined;
  const language = url.searchParams.get("language") || undefined;
  const needsAttention = url.searchParams.get("needsAttention") === "true";
  const q = url.searchParams.get("q") || undefined;
  const from = url.searchParams.get("from") || undefined;
  const to = url.searchParams.get("to") || undefined;
  const rawPage = Number(url.searchParams.get("page") || "1");
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
  const rawPageSize = url.searchParams.get("pageSize");
  const pageSize =
    rawPageSize && Number.isFinite(Number(rawPageSize))
      ? Math.floor(Number(rawPageSize))
      : undefined;

  const data = await getOpsListData({
    status,
    reason,
    brand,
    language,
    needsAttention,
    q,
    from,
    to,
    page,
    pageSize,
  });

  return NextResponse.json(data);
}
