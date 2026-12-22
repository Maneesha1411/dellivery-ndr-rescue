import {
  Noto_Sans,
  Noto_Sans_Devanagari,
  Noto_Sans_Tamil,
} from "next/font/google";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { prisma } from "@/lib/db/prisma";
import ChatClient from "./ChatClient";

const notoSans = Noto_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

const notoDevanagari = Noto_Sans_Devanagari({
  subsets: ["devanagari"],
  weight: ["400", "500", "600"],
});

const notoTamil = Noto_Sans_Tamil({
  subsets: ["tamil"],
  weight: ["400", "500", "600"],
});

async function ChatLoader({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  await connection();
  const { conversationId } = await params;

  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      shipment: {
        select: { awb: true, brand: true, status: true, reasonCode: true },
      },
      messages: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          direction: true,
          author: true,
          text: true,
          createdAt: true,
        },
      },
    },
  });

  if (!conv) {
    notFound();
  }

  return (
    <ChatClient
      conversationId={conv.id}
      initialData={{
        id: conv.id,
        state: conv.state,
        mode: conv.mode,
        language: conv.language,
        shipment: conv.shipment,
        messages: conv.messages.map((m) => ({
          id: m.id,
          direction: m.direction,
          author: m.author,
          text: m.text,
          createdAt: m.createdAt.toISOString(),
        })),
      }}
    />
  );
}

export default function CustomerChatPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const fontClasses = `${notoSans.className} ${notoDevanagari.className} ${notoTamil.className}`;

  return (
    <div className={fontClasses}>
      <Suspense
        fallback={
          <div className="min-h-screen bg-[#efeae2] flex items-center justify-center text-sm text-gray-600">
            Loading chat...
          </div>
        }
      >
        <ChatLoader params={params} />
      </Suspense>
    </div>
  );
}
