export type ReattemptSlot = "morning" | "afternoon" | "evening";

export interface TmsCustomer {
  name: string;
  phone: string;
  preferred_language: string | null;
}

export interface TmsAddress {
  line1: string;
  landmark?: string | null;
  city: string;
  pincode: string;
}

export interface TmsItem {
  sku: string;
  name: string;
  qty: number;
}

export interface TmsNdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer: TmsCustomer;
  address: TmsAddress;
  items: TmsItem[];
  status?: string;
}

export interface TmsNdrListResponse {
  data: TmsNdrEvent[];
  page: number;
  per_page: number;
  total: number;
  next_page: number | null;
}

export interface TmsNextAttempt {
  date: string;
  slot: ReattemptSlot;
}

export interface TmsTimelineEntry {
  at: string;
  event: string;
  detail: string;
}

export interface TmsShipment {
  awb: string;
  brand?: string;
  status: string;
  payment_mode: string;
  cod_amount?: number;
  address: TmsAddress;
  next_attempt: TmsNextAttempt | null;
  opted_out: boolean;
  payment_link?: string | null;
  timeline?: TmsTimelineEntry[];
}

export interface TmsWriteShipmentResponse {
  awb: string;
  status: string;
  next_attempt: TmsNextAttempt | null;
  address: TmsAddress;
  payment_mode: string;
  payment_link: string | null;
  opted_out: boolean;
}

export interface TmsPincodeResponse {
  pincode: string;
  valid: boolean;
  serviceable: boolean;
}

export interface TmsPincodeCheckResult extends TmsPincodeResponse {
  usable: boolean;
}

export interface TmsErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

export interface ReattemptInput {
  date: string;
  slot: ReattemptSlot;
  outboxActionId: string;
  note?: string;
}

export interface UpdateAddressInput {
  line1: string;
  landmark: string;
  city: string;
  pincode: string;
}
