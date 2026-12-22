import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";

const BASE_URL = (
  process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net"
).replace(/\/+$/, "");
const API_KEY = process.env.TMS_API_KEY?.trim();

if (!API_KEY) {
  console.error("Missing TMS_API_KEY environment variable.");
  process.exit(1);
}

interface TmsResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Formats a Date shifted by `offsetDays` in IST (Asia/Kolkata) as YYYY-MM-DD.
 */
function formatIstDate(offsetDays: number): { date: string; weekday: number } {
  const now = new Date();
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const target = new Date(istMs + offsetDays * 24 * 60 * 60 * 1000);
  const year = target.getUTCFullYear();
  const month = String(target.getUTCMonth() + 1).padStart(2, "0");
  const day = String(target.getUTCDate()).padStart(2, "0");
  return {
    date: `${year}-${month}-${day}`,
    weekday: target.getUTCDay(), // 0 = Sunday
  };
}

function getNextSundayIst(): string {
  for (let offset = 0; offset < 7; offset++) {
    const info = formatIstDate(offset);
    if (info.weekday === 0) {
      return info.date;
    }
  }
  return formatIstDate(0).date;
}

async function requestTms(
  method: "GET" | "POST",
  endpoint: string,
  body?: unknown,
  options: {
    retryOn5xx?: boolean;
    retryOn429?: boolean;
    extraHeaders?: Record<string, string>;
  } = {},
): Promise<TmsResponse> {
  const { retryOn5xx = true, retryOn429 = true, extraHeaders = {} } = options;
  const url = `${BASE_URL}${endpoint}`;

  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });

    const rawText = await res.text();
    let parsed: unknown = rawText;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // Keep raw text if response is not JSON
    }

    if (res.status === 429 && retryOn429 && attempt < 5) {
      const retryAfterSec = Number(headers["retry-after"] ?? "2");
      await sleep((Number.isFinite(retryAfterSec) ? retryAfterSec : 2) * 1000);
      continue;
    }

    if (res.status >= 500 && retryOn5xx && attempt < 5) {
      await sleep(300 * attempt);
      continue;
    }

    return { status: res.status, headers, body: parsed };
  }

  throw new Error(`Exhausted retries for ${method} ${endpoint}`);
}

const NAME_KEYS = new Set([
  "name",
  "customer_name",
  "consignee_name",
  "recipient_name",
  "buyer_name",
  "contact_name",
  "sender_name",
  "agent_name",
]);

const PHONE_KEYS = new Set([
  "phone",
  "mobile",
  "customer_phone",
  "consignee_phone",
  "alternate_phone",
  "contact_phone",
  "tel",
]);

const ADDRESS_KEYS = new Set([
  "address",
  "line1",
  "line2",
  "address_line1",
  "address_line2",
  "street",
  "landmark",
  "delivery_address",
  "shipping_address",
  "full_address",
]);

function redactPii(value: unknown, parentKey = ""): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactPii(item, parentKey));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lk = k.toLowerCase();
      if (NAME_KEYS.has(lk) && typeof v === "string") {
        out[k] = "[REDACTED_NAME]";
      } else if (PHONE_KEYS.has(lk) && (typeof v === "string" || typeof v === "number")) {
        out[k] = "[REDACTED_PHONE]";
      } else if (ADDRESS_KEYS.has(lk)) {
        if (typeof v === "string") {
          out[k] = "[REDACTED_ADDRESS]";
        } else if (v !== null && typeof v === "object") {
          out[k] = redactAddressObject(v as Record<string, unknown>);
        } else {
          out[k] = v;
        }
      } else {
        out[k] = redactPii(v, lk);
      }
    }
    return out;
  }
  if (typeof value === "string") {
    // Redact inline 10-digit Indian phone numbers if present in notes/strings
    return value.replace(/\b(?:\+?91[-\s]?)?[6-9]\d{9}\b/g, "[REDACTED_PHONE]");
  }
  return value;
}

function redactAddressObject(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const lk = k.toLowerCase();
    if (lk === "city" || lk === "state" || lk === "pincode" || lk === "postal_code") {
      out[k] = v;
    } else if (typeof v === "string") {
      out[k] = "[REDACTED_ADDRESS]";
    } else {
      out[k] = redactPii(v, lk);
    }
  }
  return out;
}

function extractItems(body: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(body)) {
    return body as Array<Record<string, unknown>>;
  }
  if (body !== null && typeof body === "object") {
    const rec = body as Record<string, unknown>;
    for (const key of ["data", "items", "events", "results", "ndrs"]) {
      if (Array.isArray(rec[key])) {
        return rec[key] as Array<Record<string, unknown>>;
      }
    }
  }
  return [];
}

function extractStringField(
  obj: Record<string, unknown>,
  candidates: string[],
): string | undefined {
  for (const key of candidates) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function formatJsonBlock(data: unknown): string {
  return "```json\n" + JSON.stringify(data, null, 2) + "\n```";
}

function extractRelevantHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (
      k === "retry-after" ||
      k.includes("ratelimit") ||
      k.includes("rate-limit") ||
      k.includes("idempotency")
    ) {
      out[k] = v;
    }
  }
  return out;
}

function formatHeadersLine(headers: Record<string, string>): string {
  const relevant = extractRelevantHeaders(headers);
  if (Object.keys(relevant).length === 0) {
    return "- Relevant headers: `(none)`";
  }
  return `- Relevant headers: \`${JSON.stringify(relevant)}\``;
}

async function main() {
  const sections: string[] = [
    "# TMS Sandbox Observed Responses",
    "",
    `Observed at: ${new Date().toISOString()}`,
    `Base URL: \`${BASE_URL}\``,
    "",
    "> All customer names, phone numbers, and street/landmark addresses have been replaced with placeholders.",
    "",
  ];

  // 1. GET /v1/ndr?status=open&page=1&per_page=50
  console.log("1. Fetching GET /v1/ndr?status=open&page=1&per_page=50 ...");
  const ndrPage1 = await requestTms("GET", "/v1/ndr?status=open&page=1&per_page=50");
  if (ndrPage1.status !== 200) {
    throw new Error(
      `GET /v1/ndr failed with status ${ndrPage1.status}: ${JSON.stringify(ndrPage1.body)}`,
    );
  }

  const ndrBody = ndrPage1.body as Record<string, unknown>;
  const nextPage = ndrBody?.next_page ?? null;
  const items = extractItems(ndrPage1.body);
  if (items.length === 0) {
    throw new Error("No open NDR items returned from GET /v1/ndr.");
  }

  const sampleItem = items[0];
  const sampleAwb = extractStringField(sampleItem, ["awb", "awb_number", "tracking_id"]);
  if (!sampleAwb) {
    throw new Error("Could not extract AWB from first NDR item.");
  }

  const redactedSampleItem = redactPii(sampleItem);
  const responseShape: Record<string, unknown> = {};
  if (ndrBody && typeof ndrBody === "object" && !Array.isArray(ndrBody)) {
    for (const [k, v] of Object.entries(ndrBody)) {
      if (Array.isArray(v)) {
        responseShape[k] = [redactedSampleItem];
      } else {
        responseShape[k] = redactPii(v);
      }
    }
  }

  sections.push(
    "## 1. GET /v1/ndr?status=open&page=1&per_page=50",
    "",
    `- Status: \`${ndrPage1.status}\``,
    formatHeadersLine(ndrPage1.headers),
    `- Total count on page: \`${items.length}\``,
    `- \`next_page\`: \`${JSON.stringify(nextPage)}\``,
    "",
    "Response shape (with one example item):",
    "",
    formatJsonBlock(Array.isArray(ndrPage1.body) ? [redactedSampleItem] : responseShape),
    "",
  );

  // 2. GET /v1/ndr?awb=<one awb>
  console.log(`2. Fetching GET /v1/ndr?awb=${sampleAwb} ...`);
  const ndrByAwb = await requestTms(
    "GET",
    `/v1/ndr?awb=${encodeURIComponent(sampleAwb)}`,
  );
  sections.push(
    `## 2. GET /v1/ndr?awb=${sampleAwb}`,
    "",
    `- Status: \`${ndrByAwb.status}\``,
    formatHeadersLine(ndrByAwb.headers),
    "",
    formatJsonBlock(redactPii(ndrByAwb.body)),
    "",
  );

  // 3. GET /v1/shipments/<awb>
  console.log(`3. Fetching GET /v1/shipments/${sampleAwb} ...`);
  const shipment = await requestTms(
    "GET",
    `/v1/shipments/${encodeURIComponent(sampleAwb)}`,
  );
  sections.push(
    `## 3. GET /v1/shipments/${sampleAwb}`,
    "",
    `- Status: \`${shipment.status}\``,
    formatHeadersLine(shipment.headers),
    "",
    formatJsonBlock(redactPii(shipment.body)),
    "",
  );

  // Determine a served pincode from the shipment or NDR item
  const shipmentObj =
    shipment.body && typeof shipment.body === "object"
      ? (shipment.body as Record<string, unknown>)
      : {};
  const addressObj =
    shipmentObj.address && typeof shipmentObj.address === "object"
      ? (shipmentObj.address as Record<string, unknown>)
      : undefined;
  const servedPincode =
    extractStringField(shipmentObj, ["pincode", "destination_pincode"]) ??
    (addressObj ? extractStringField(addressObj, ["pincode", "postal_code"]) : undefined) ??
    extractStringField(sampleItem, ["pincode", "destination_pincode"]) ??
    "400001";

  // 4. GET /v1/pincodes/<served pincode>
  console.log(`4. Fetching GET /v1/pincodes/${servedPincode} ...`);
  const validPincode = await requestTms(
    "GET",
    `/v1/pincodes/${encodeURIComponent(servedPincode)}`,
  );
  sections.push(
    `## 4. GET /v1/pincodes/${servedPincode} (served)`,
    "",
    `- Status: \`${validPincode.status}\``,
    formatHeadersLine(validPincode.headers),
    "",
    formatJsonBlock(redactPii(validPincode.body)),
    "",
  );

  // 5. GET /v1/pincodes/41102 (invalid)
  console.log("5. Fetching GET /v1/pincodes/41102 (invalid) ...");
  const invalidPincode = await requestTms("GET", "/v1/pincodes/41102");
  sections.push(
    "## 5. GET /v1/pincodes/41102 (invalid)",
    "",
    `- Status: \`${invalidPincode.status}\``,
    formatHeadersLine(invalidPincode.headers),
    "",
    formatJsonBlock(redactPii(invalidPincode.body)),
    "",
  );

  // 6. Trigger 429 rate limit
  console.log("6. Triggering 429 rate limit ...");
  let rateLimitRes: TmsResponse | undefined;
  for (let i = 0; i < 40; i++) {
    const res = await requestTms(
      "GET",
      `/v1/pincodes/${encodeURIComponent(servedPincode)}`,
      undefined,
      { retryOn429: false, retryOn5xx: false },
    );
    if (res.status === 429) {
      rateLimitRes = res;
      break;
    }
  }
  if (!rateLimitRes) {
    throw new Error("Did not receive a 429 response within 40 rapid requests.");
  }
  sections.push(
    "## 6. Rate Limit Response (429)",
    "",
    `- Status: \`${rateLimitRes.status}\``,
    `- \`Retry-After\`: \`${rateLimitRes.headers["retry-after"] ?? "missing"}\``,
    formatHeadersLine(rateLimitRes.headers),
    "",
    formatJsonBlock(redactPii(rateLimitRes.body)),
    "",
  );

  // Wait out Retry-After before testing invalid reattempts
  const waitSec = Number(rateLimitRes.headers["retry-after"] ?? "5");
  if (Number.isFinite(waitSec) && waitSec > 0) {
    console.log(`Waiting ${waitSec}s for rate limit window to reset...`);
    await sleep((waitSec + 1) * 1000);
  }

  // 7. Invalid reattempts (Sunday, 5 days ahead, yesterday in IST)
  const sundayDate = getNextSundayIst();
  const fiveDaysAhead = formatIstDate(5).date;
  const yesterday = formatIstDate(-1).date;

  const reattemptTests = [
    { label: "Sunday date (IST)", date: sundayDate },
    { label: "5 days ahead (IST)", date: fiveDaysAhead },
    { label: "Yesterday (IST)", date: yesterday },
  ];

  sections.push("## 7. Invalid Reattempt Error Responses", "");

  for (const test of reattemptTests) {
    console.log(`7. Testing invalid reattempt (${test.label}: ${test.date}) on ${sampleAwb} ...`);
    const res = await requestTms(
      "POST",
      `/v1/shipments/${encodeURIComponent(sampleAwb)}/reattempt`,
      {
        date: test.date,
        slot: "morning",
        note: "explore-tms invalid date check",
      },
    );

    if (res.status >= 200 && res.status < 300) {
      throw new Error(
        `UNEXPECTEDLY ACCEPTED reattempt for AWB ${sampleAwb} (${test.label}: ${test.date}) with status ${res.status}`,
      );
    }

    sections.push(
      `### ${test.label}: \`${test.date}\` (AWB: \`${sampleAwb}\`)`,
      "",
      `- Status: \`${res.status}\``,
      formatHeadersLine(res.headers),
      "",
      formatJsonBlock(redactPii(res.body)),
      "",
    );
  }

  const outPath = path.resolve(process.cwd(), "docs/tms-observed.md");
  await writeFile(outPath, sections.join("\n"), "utf8");
  console.log(`Saved observed responses to ${outPath}`);
}

async function runWriteExperiment() {
  console.log("Fetching page 1 of open NDRs to pick one AWB...");
  const ndrPage1 = await requestTms("GET", "/v1/ndr?status=open&page=1&per_page=50");
  if (ndrPage1.status !== 200) {
    throw new Error(
      `GET /v1/ndr failed with status ${ndrPage1.status}: ${JSON.stringify(ndrPage1.body)}`,
    );
  }
  const items = extractItems(ndrPage1.body);
  if (items.length === 0) {
    throw new Error("No open NDR items returned from GET /v1/ndr.");
  }
  const awb = extractStringField(items[0], ["awb", "awb_number", "tracking_id"]);
  if (!awb) {
    throw new Error("Could not extract AWB from first NDR item.");
  }

  const tomorrowIst = formatIstDate(1).date;
  const idempotencyKey = "explore-test-1";
  const endpoint = `/v1/shipments/${encodeURIComponent(awb)}/reattempt`;

  const sections: string[] = [
    "",
    "## 8. Write & Idempotency Experiment",
    "",
    `- AWB used: \`${awb}\` (**used for exploration - do not use in demos**)`,
    `- Reattempt date (tomorrow IST): \`${tomorrowIst}\``,
    `- \`Idempotency-Key\`: \`${idempotencyKey}\``,
    "",
  ];

  // 1. Valid reattempt: tomorrow (IST), slot morning
  console.log(`1. Booking valid reattempt for ${awb} on ${tomorrowIst} (morning)...`);
  const req1 = await requestTms(
    "POST",
    endpoint,
    { date: tomorrowIst, slot: "morning", note: "explore-tms idempotency test" },
    { extraHeaders: { "Idempotency-Key": idempotencyKey } },
  );
  sections.push(
    "### 8.1 First Request (`slot: morning`, `Idempotency-Key: explore-test-1`)",
    "",
    `- Status: \`${req1.status}\``,
    `- Headers:`,
    "",
    formatJsonBlock(req1.headers),
    "",
    `- Body:`,
    "",
    formatJsonBlock(redactPii(req1.body)),
    "",
  );

  // 2. Exact same request with same Idempotency-Key
  console.log(`2. Repeating exact same request with ${idempotencyKey}...`);
  const req2 = await requestTms(
    "POST",
    endpoint,
    { date: tomorrowIst, slot: "morning", note: "explore-tms idempotency test" },
    { extraHeaders: { "Idempotency-Key": idempotencyKey } },
  );
  sections.push(
    "### 8.2 Second Request (identical payload, same `Idempotency-Key`)",
    "",
    `- Status: \`${req2.status}\``,
    `- Headers:`,
    "",
    formatJsonBlock(req2.headers),
    "",
    `- Body:`,
    "",
    formatJsonBlock(redactPii(req2.body)),
    "",
  );

  // 3. Same Idempotency-Key, different slot (evening)
  console.log(`3. Sending third request with ${idempotencyKey} and slot: evening...`);
  const req3 = await requestTms(
    "POST",
    endpoint,
    { date: tomorrowIst, slot: "evening", note: "explore-tms idempotency test" },
    { extraHeaders: { "Idempotency-Key": idempotencyKey } },
  );
  sections.push(
    "### 8.3 Third Request (`slot: evening`, same `Idempotency-Key`)",
    "",
    `- Status: \`${req3.status}\``,
    `- Headers:`,
    "",
    formatJsonBlock(req3.headers),
    "",
    `- Body:`,
    "",
    formatJsonBlock(redactPii(req3.body)),
    "",
  );

  // 4. GET /v1/shipments/<awb> for next_attempt and full timeline
  console.log(`4. Fetching GET /v1/shipments/${awb} ...`);
  const shipment = await requestTms(
    "GET",
    `/v1/shipments/${encodeURIComponent(awb)}`,
  );
  const shipmentBody =
    shipment.body && typeof shipment.body === "object"
      ? (redactPii(shipment.body) as Record<string, unknown>)
      : {};
  sections.push(
    `### 8.4 Shipment State After Reattempt (\`GET /v1/shipments/${awb}\`)`,
    "",
    `- Status: \`${shipment.status}\``,
    formatHeadersLine(shipment.headers),
    "",
    formatJsonBlock({
      awb: shipmentBody.awb ?? awb,
      status: shipmentBody.status,
      next_attempt: shipmentBody.next_attempt ?? null,
      timeline: shipmentBody.timeline ?? [],
    }),
    "",
  );

  const outPath = path.resolve(process.cwd(), "docs/tms-observed.md");
  await appendFile(outPath, sections.join("\n"), "utf8");
  console.log(`Appended write experiment results to ${outPath}`);
}

const isWriteExperiment = process.argv.includes("--write-experiment");

(isWriteExperiment ? runWriteExperiment() : main()).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
