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

export function getStatusChipClass(state: string): string {
  switch (state) {
    case "INIT":
      return "bg-slate-100 text-slate-700 border-slate-300";
    case "OPENED":
      return "bg-blue-100 text-blue-900 border-blue-300";
    case "COLLECTING":
    case "CONFIRMING":
      return "bg-amber-100 text-amber-900 border-amber-300";
    case "DONE":
      return "bg-emerald-100 text-emerald-900 border-emerald-300";
    case "HANDED_TO_OPS":
      return "bg-orange-100 text-orange-900 border-orange-300";
    case "OPTED_OUT":
    case "CLOSED":
      return "bg-slate-700 text-white border-slate-800";
    default:
      return "bg-slate-100 text-slate-800 border-slate-300";
  }
}
