# TMS Sandbox Observed Responses

Observed at: 2026-12-22T05:10:51.592Z
Base URL: `https://d2fx6o52qv8n2b.cloudfront.net`

> All customer names, phone numbers, and street/landmark addresses have been replaced with placeholders.

## 1. GET /v1/ndr?status=open&page=1&per_page=50

- Status: `200`
- Relevant headers: `(none)`
- Total count on page: `50`
- `next_page`: `2`

Response shape (with one example item):

```json
{
  "data": [
    {
      "ndr_id": "NDRFC7300001",
      "awb": "DLVFC73100000",
      "brand": "Wakefit",
      "reason_code": "CUSTOMER_NOT_REACHABLE",
      "courier_remark": "Phone switched off, no answer at door",
      "attempt_no": 2,
      "attempted_at": "2026-12-18T03:40:44.503Z",
      "payment_mode": "COD",
      "cod_amount": 399,
      "customer": {
        "name": "[REDACTED_NAME]",
        "phone": "[REDACTED_PHONE]",
        "preferred_language": null
      },
      "address": {
        "line1": "[REDACTED_ADDRESS]",
        "city": "Mumbai",
        "pincode": "400013"
      },
      "items": [
        {
          "sku": "SKU8413",
          "name": "[REDACTED_NAME]",
          "qty": 1
        }
      ]
    }
  ],
  "page": 1,
  "per_page": 50,
  "total": 2000,
  "next_page": 2
}
```

## 2. GET /v1/ndr?awb=DLVFC73100000

- Status: `200`
- Relevant headers: `(none)`

```json
{
  "data": [
    {
      "ndr_id": "NDRFC7300001",
      "awb": "DLVFC73100000",
      "brand": "Wakefit",
      "reason_code": "CUSTOMER_NOT_REACHABLE",
      "courier_remark": "Phone switched off, no answer at door",
      "attempt_no": 2,
      "attempted_at": "2026-12-18T03:40:44.503Z",
      "payment_mode": "COD",
      "cod_amount": 399,
      "customer": {
        "name": "[REDACTED_NAME]",
        "phone": "[REDACTED_PHONE]",
        "preferred_language": null
      },
      "address": {
        "line1": "[REDACTED_ADDRESS]",
        "city": "Mumbai",
        "pincode": "400013"
      },
      "items": [
        {
          "sku": "SKU8413",
          "name": "[REDACTED_NAME]",
          "qty": 1
        }
      ],
      "status": "open"
    }
  ],
  "page": 1,
  "per_page": 1,
  "total": 1,
  "next_page": null
}
```

## 3. GET /v1/shipments/DLVFC73100000

- Status: `200`
- Relevant headers: `(none)`

```json
{
  "awb": "DLVFC73100000",
  "brand": "Wakefit",
  "status": "NDR",
  "payment_mode": "COD",
  "cod_amount": 399,
  "address": {
    "line1": "[REDACTED_ADDRESS]",
    "city": "Mumbai",
    "pincode": "400013"
  },
  "next_attempt": null,
  "opted_out": false,
  "timeline": [
    {
      "at": "2026-12-18T03:40:44.503Z",
      "event": "DELIVERY_FAILED",
      "detail": "CUSTOMER_NOT_REACHABLE"
    }
  ]
}
```

## 4. GET /v1/pincodes/400013 (served)

- Status: `200`
- Relevant headers: `(none)`

```json
{
  "pincode": "400013",
  "valid": true,
  "serviceable": true
}
```

## 5. GET /v1/pincodes/41102 (invalid)

- Status: `200`
- Relevant headers: `(none)`

```json
{
  "pincode": "41102",
  "valid": false,
  "serviceable": false
}
```

## 6. Rate Limit Response (429)

- Status: `429`
- `Retry-After`: `7`
- Relevant headers: `{"retry-after":"7"}`

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests"
  }
}
```

## 7. Invalid Reattempt Error Responses

### Sunday date (IST): `2026-12-27` (AWB: `DLVFC73100000`)

- Status: `422`
- Relevant headers: `(none)`

```json
{
  "error": {
    "code": "BAD_DATE",
    "message": "date must be between 2026-12-22 and 2026-12-25"
  }
}
```

### 5 days ahead (IST): `2026-12-27` (AWB: `DLVFC73100000`)

- Status: `422`
- Relevant headers: `(none)`

```json
{
  "error": {
    "code": "BAD_DATE",
    "message": "date must be between 2026-12-22 and 2026-12-25"
  }
}
```

### Yesterday (IST): `2026-12-21` (AWB: `DLVFC73100000`)

- Status: `422`
- Relevant headers: `(none)`

```json
{
  "error": {
    "code": "BAD_DATE",
    "message": "date must be between 2026-12-22 and 2026-12-25"
  }
}
```

## 8. Write & Idempotency Experiment

- AWB used: `DLVFC73100000` (**used for exploration - do not use in demos**)
- Reattempt date (tomorrow IST): `2026-12-23`
- `Idempotency-Key`: `explore-test-1`

### 8.1 First Request (`slot: morning`, `Idempotency-Key: explore-test-1`)

- Status: `200`
- Headers:

```json
{
  "connection": "keep-alive",
  "content-type": "application/json",
  "date": "Tue, 22 Dec 2026 05:13:41 GMT",
  "transfer-encoding": "chunked",
  "via": "1.1 109486c6716bcd12a9f0404a8ac237ca.cloudfront.net (CloudFront)",
  "x-amz-cf-id": "WYvhJqz7qe4NkpEDLJ_pCGJSEfT8KVzw-mFcPcV4zXKujpqvJPWtzg==",
  "x-amz-cf-pop": "BLR50-P3",
  "x-cache": "Miss from cloudfront"
}
```

- Body:

```json
{
  "awb": "DLVFC73100000",
  "status": "REATTEMPT_SCHEDULED",
  "next_attempt": {
    "date": "2026-12-23",
    "slot": "morning"
  },
  "address": {
    "line1": "[REDACTED_ADDRESS]",
    "city": "Mumbai",
    "pincode": "400013"
  },
  "payment_mode": "COD",
  "payment_link": null,
  "opted_out": false
}
```

### 8.2 Second Request (identical payload, same `Idempotency-Key`)

- Status: `200`
- Headers:

```json
{
  "connection": "keep-alive",
  "content-type": "application/json",
  "date": "Tue, 22 Dec 2026 05:13:41 GMT",
  "idempotent-replay": "true",
  "transfer-encoding": "chunked",
  "via": "1.1 9bdbce6515093fcc3ef304e865eb71b4.cloudfront.net (CloudFront)",
  "x-amz-cf-id": "V9lLE0rL1lwgASFsbGbGyupaLtKxp3qVJHgRi8hh0hCodxgQtrBKeQ==",
  "x-amz-cf-pop": "BLR50-P3",
  "x-cache": "Miss from cloudfront"
}
```

- Body:

```json
{
  "awb": "DLVFC73100000",
  "status": "REATTEMPT_SCHEDULED",
  "next_attempt": {
    "date": "2026-12-23",
    "slot": "morning"
  },
  "address": {
    "line1": "[REDACTED_ADDRESS]",
    "city": "Mumbai",
    "pincode": "400013"
  },
  "payment_mode": "COD",
  "payment_link": null,
  "opted_out": false
}
```

### 8.3 Third Request (`slot: evening`, same `Idempotency-Key`)

- Status: `200`
- Headers:

```json
{
  "connection": "keep-alive",
  "content-type": "application/json",
  "date": "Tue, 22 Dec 2026 05:13:41 GMT",
  "idempotent-replay": "true",
  "transfer-encoding": "chunked",
  "via": "1.1 109486c6716bcd12a9f0404a8ac237ca.cloudfront.net (CloudFront)",
  "x-amz-cf-id": "uU6qAl2HAUBksHcCbUzCXKgBRmpAsez3I-Ur3QWz58_nbDFM5miwCA==",
  "x-amz-cf-pop": "BLR50-P3",
  "x-cache": "Miss from cloudfront"
}
```

- Body:

```json
{
  "awb": "DLVFC73100000",
  "status": "REATTEMPT_SCHEDULED",
  "next_attempt": {
    "date": "2026-12-23",
    "slot": "morning"
  },
  "address": {
    "line1": "[REDACTED_ADDRESS]",
    "city": "Mumbai",
    "pincode": "400013"
  },
  "payment_mode": "COD",
  "payment_link": null,
  "opted_out": false
}
```

### 8.4 Shipment State After Reattempt (`GET /v1/shipments/DLVFC73100000`)

- Status: `200`
- Relevant headers: `(none)`

```json
{
  "awb": "DLVFC73100000",
  "status": "REATTEMPT_SCHEDULED",
  "next_attempt": {
    "date": "2026-12-23",
    "slot": "morning"
  },
  "timeline": [
    {
      "at": "2026-12-18T03:40:44.503Z",
      "event": "DELIVERY_FAILED",
      "detail": "CUSTOMER_NOT_REACHABLE"
    },
    {
      "at": "2026-12-22T05:13:41.871Z",
      "event": "REATTEMPT_SCHEDULED",
      "detail": "2026-12-23 morning: explore-tms idempotency test"
    }
  ]
}
```
