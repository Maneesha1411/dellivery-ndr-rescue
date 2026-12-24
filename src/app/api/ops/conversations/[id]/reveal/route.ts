import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { getOpsSession } from "@/lib/ops/auth";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getOpsSession(req);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const conv = await prisma.conversation.findUnique({
    where: { id },
    include: {
      shipment: {
        select: {
          awb: true,
          phone: true,
          addressLine1: true,
          customerName: true,
        },
      },
    },
  });

  if (!conv) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  await prisma.timelineEvent.create({
    data: {
      awb: conv.awb,
      type: "PII_REVEALED",
      data: {
        opsUser: session.username,
        fields: ["phone", "addressLine1", "customerName"],
      },
    },
  });

  return NextResponse.json({
    phone: conv.shipment.phone,
    addressLine1: conv.shipment.addressLine1,
    customerName: conv.shipment.customerName,
  });
}
