import { closeDb, prisma } from "../src/lib/db/prisma";
import {
  processCustomerMessage,
  startConversationForAwb,
} from "../src/lib/agent/conversation-service";
import { createTmsClient } from "../src/lib/tms/client";

async function main() {
  try {
    const apiKey = process.env.TMS_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("Missing TMS_API_KEY");
    }
    const baseUrl = (
      process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
    ).trim();

    const client = createTmsClient({ baseUrl, apiKey });
    const page1 = await client.listNdrPage(1, 50);
    const target =
      page1.data.find(
        (d) =>
          d.awb !== "DLVFC73100000" &&
          d.awb !== "DLVFC73100001" &&
          d.reason_code === "CUSTOMER_NOT_REACHABLE",
      ) ?? page1.data[0];

    if (!target) {
      throw new Error("No open NDR found");
    }

    console.log(
      "Selected AWB:",
      target.awb,
      "Brand:",
      target.brand,
      "Reason:",
      target.reason_code,
    );

    const started = await startConversationForAwb({
      prisma,
      awb: target.awb,
      tmsApiKey: apiKey,
    });
    console.log("Start:", started);

    const turn1 = await processCustomerMessage({
      prisma,
      conversationId: started.conversation_id,
      text: "Main ghar pe nahi tha, parso subah theek hai",
    });
    console.log("Turn 1:", turn1);

    const turn2 = await processCustomerMessage({
      prisma,
      conversationId: started.conversation_id,
      text: "Haan sahi hai",
    });
    console.log("Turn 2:", turn2);

    const afterShipment = await client.getShipment(target.awb);
    console.log("TMS Shipment after:", {
      awb: afterShipment.awb,
      status: afterShipment.status,
      next_attempt: afterShipment.next_attempt,
    });
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
