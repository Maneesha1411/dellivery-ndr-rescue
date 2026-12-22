const REASON_LABELS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: "Customer not reachable",
  ADDRESS_ISSUE: "Address issue",
  COD_NOT_READY: "COD not ready",
  CUSTOMER_REFUSED: "Customer refused",
  FUTURE_DELIVERY_REQUESTED: "Future delivery requested",
};

export function formatReasonCode(code: string): string {
  if (REASON_LABELS[code]) return REASON_LABELS[code];
  const lower = code.toLowerCase().replaceAll("_", " ");
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
