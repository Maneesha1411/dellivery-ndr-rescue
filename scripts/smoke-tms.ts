import { createTmsClient } from "../src/lib/tms/client";

const baseUrl = (
  process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
).trim();

async function main() {
  const apiKey = process.env.TMS_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Missing TMS_API_KEY");
  }

  const client = createTmsClient({ baseUrl, apiKey });

  const page1 = await client.listNdrPage(1, 50);
  const firstNdr = page1.data[0];
  if (!firstNdr) {
    throw new Error("No open NDRs returned on page 1");
  }

  console.log("listNdrPage(1):", {
    status: "ok",
    page: page1.page,
    per_page: page1.per_page,
    count: page1.data.length,
    total: page1.total,
    next_page: page1.next_page,
    responseFields: Object.keys(page1),
    itemFields: Object.keys(firstNdr),
  });

  const shipment = await client.getShipment(firstNdr.awb);
  console.log("getShipment(firstAwb):", {
    status: shipment.status,
    timelineCount: shipment.timeline?.length ?? 0,
    fields: Object.keys(shipment),
    addressFields: Object.keys(shipment.address),
  });

  const validPin = await client.checkPincode(shipment.address.pincode);
  console.log("checkPincode(shipment.pincode):", {
    valid: validPin.valid,
    serviceable: validPin.serviceable,
    usable: validPin.usable,
    fields: Object.keys(validPin),
  });

  const invalidPin = await client.checkPincode("41102");
  console.log("checkPincode(41102):", {
    valid: invalidPin.valid,
    serviceable: invalidPin.serviceable,
    usable: invalidPin.usable,
    fields: Object.keys(invalidPin),
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
