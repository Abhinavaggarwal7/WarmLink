# WarmLink Lambda API

This document describes the v2 backend and Phase 6 extraction actions in this repository. It uses the existing `WarmLink` DynamoDB table (partition key `id`, String; no sort key). Repository code and AWS deployment state are not verified against each other here. Bedrock extraction is disabled by default.

The React frontend calls the Lambda through the local Vite middleware with AWS SDK for JavaScript `InvokeCommand`. The middleware constructs a Function URL payload-format 2.0-shaped event and supplies `X-Demo-Key` server-side. It does not use a Function URL or API Gateway. See the root [README](../README.md) for local setup and current deployment status.

## Invocation and response envelope

Every POST event requires `X-Demo-Key`, matching the Lambda `DEMO_KEY` environment variable. A direct Lambda console event can use the same headers and an `action` in its JSON body.

The handler returns:

```json
{"statusCode":200,"headers":{"content-type":"application/json"},"body":"<JSON string>"}
```

Successful action data is inside the decoded `body`. Internal DynamoDB errors are logged in sanitized form and returned as a generic HTTP 500 response.

The `parse_donation` and `parse_request` actions use the same authenticated Lambda entry point. They do not construct the DynamoDB service or read/write records. Raw user text is validated locally by the Lambda and is never logged or passed to Bedrock; the model receives only recognized category, locality, quantity, unit, and urgency cues. Names, phone numbers, addresses, and arbitrary text/instructions are excluded from that evidence.

## Actions

### `parse_donation` and `parse_request`

These optional actions call the Bedrock Runtime Converse API only after an explicit form button click. The Lambda checks `BEDROCK_ENABLED`; the default is disabled. The request contains only `text`, which must be a non-empty string no longer than 500 characters:

```json
{"action":"parse_donation","text":"I want to donate 20 blankets in Gomti Nagar."}
```

Use `parse_request` for NGO requests. A successful response is a validated extraction. Missing or ambiguous values are `null`; `missingFields` is computed by the backend and includes only the required fields for that form. Request urgency is included only when explicit; donation urgency is always null. A multi-category input returns `category` and `quantity` as null, marks them missing, and sets `clarificationRequired: true`.

```json
{"category":"Blankets","quantity":20,"locality":"Gomti Nagar","urgency":null,"missingFields":[]}
```

The model cannot create a record. The frontend puts returned values into editable fields; the user must review and submit through `add_donation` or `add_request`. Example buttons only fill the text area. No extraction happens on typing or page load, and the UI prevents repeated extraction while one is running. Input over 500 characters is rejected; Converse is configured for at most 200 output tokens, temperature 0, 3-second connect and 15-second read timeouts, and one total SDK attempt. Disabled, throttled, access-denied, and timeout states return safe messages; internal error details are not exposed or logged.

The prompt treats model input as untrusted evidence and has no tools. The Lambda validates JSON shape, categories, locality, quantity bounds, and urgency before returning a result. It accepts either bare JSON or JSON wrapped in a Markdown `json` fence, then applies the same validation. It sends no database items, donor names, phone numbers, or addresses to Bedrock. The evidence filter intentionally drops unrecognized words; if it cannot identify a supported detail, the user can enter it manually.

CloudWatch receives JSON extraction-stage diagnostics: action, invocation attempted/succeeded/failed, allowlisted AWS error code, stop reason, response parsing failures, schema failures, and missing/invalid field names. Diagnostics do not include user text, model output, field values, secrets, or environment values.

### `snapshot`

Returns all frontend read views from one uncached, strongly consistent table scan. The response has `dashboard`, `donations`, `requests`, `matches`, and `deliveries` keys. The local frontend uses this action for initial load and refreshes. `dashboard`, `get_donations`, `get_requests`, `matches`, and `get_deliveries` remain available as individual backward-compatible read actions.

### `dashboard`

Request: `{"action":"dashboard"}`

The dashboard sums conserved donation balances, so delivery items are not counted a second time. `outstandingRequestedUnits` is the sum of unreserved `remainingQuantity`; `reservedUnits` and `deliveredUnits` come from donation balances. `unallocatedSurplusUnits` is retained as a compatibility alias for currently available inventory.

```json
{
  "stats": {
    "availableDonationUnits": 60,
    "outstandingRequestedUnits": 10,
    "reservedUnits": 25,
    "deliveredUnits": 15,
    "unallocatedSurplusUnits": 60,
    "fullyFulfilledRequests": 2,
    "partiallyFulfilledRequests": 1,
    "requestsWithReservations": 2
  },
  "categoryBreakdown": [
    {"category":"Blankets","donatedUnits":100,"requestedUnits":50,"availableUnits":60,"reservedUnits":25,"deliveredUnits":15,"remainingRequestUnits":10}
  ],
  "recentActivities": [],
  "urgentRequirements": []
}
```

Category rows always include the supported categories. Activity and urgent-request lists are capped at 10. `fullyFulfilledRequests` counts requests with all requested units delivered; `partiallyFulfilledRequests` counts requests with some, but not all, units delivered.

### `get_donations` and `add_donation`

`get_donations` returns `{"donations":[Donation,...]}`. Every donation includes the legacy `quantity`, `allocatedQuantity`, and `surplusQuantity` fields plus normalized `originalQuantity`, `availableQuantity`, `reservedQuantity`, `deliveredQuantity`, and `version`.

```json
{"action":"add_donation","donor":"Asha Verma","category":"Blankets","quantity":12,"locality":"Gomti Nagar"}
```

`add_donation` returns HTTP 201 with `{"donation":Donation}`. Its starting balances are original=12, available=12, reserved=0, delivered=0, version=0.

### `get_requests` and `add_request`

`get_requests` returns `{"requests":[Request,...]}`. Each request includes legacy `quantity` and `allocatedQuantity` plus normalized `requestedQuantity`, `remainingQuantity`, `reservedQuantity`, `fulfilledQuantity`, and `version`.

```json
{"action":"add_request","ngo":"Sahara Community Shelter","category":"Blankets","quantity":20,"locality":"Gomti Nagar","urgency":"HIGH"}
```

`add_request` returns HTTP 201 with `{"request":Request}`. It starts with remaining=20, reserved=0, fulfilled=0, version=0.

### `matches`

Request: `{"action":"matches"}`. The response is `{"matches":[Match,...]}`. A match contains the request, a list of donor allocations, the total allocated quantity, remaining requirement, projected coverage percentage, status (`FULL_MATCH` or `PARTIAL_MATCH`), and human-readable explanations. Each allocation contains the donation, donor ID, amount, available-before/after values, and an explanation. Legacy `donation`, `allocatedQuantity`, and `surplusQuantity` fields remain for older one-donor consumers.

The plan uses no writes. Requests are ordered by urgency (HIGH, MEDIUM, LOW), oldest `createdAt`, then ID. For each request, same-locality donations are preferred; within that group the algorithm prefers exact available quantity, smallest sufficient quantity, then largest insufficient quantity. Donation IDs break ties. A temporary quantity ledger prevents the same units from being recommended to multiple requests. The algorithm is greedy and deterministic, not mathematically optimal.

### `reserve`

New multi-donor request:

```json
{
  "action":"reserve",
  "requestId":"REQUEST#<uuid>",
  "operationId":"<client-generated UUID reused on retry>",
  "allocations":[
    {"donationId":"DONATION#<uuid-1>","quantity":20},
    {"donationId":"DONATION#<uuid-2>","quantity":15}
  ]
}
```

The backend ignores client totals, strongly re-reads the records with `BatchGetItem`, checks categories, available units, request remaining units, versions and current legacy fields, then writes one transaction. On success it returns HTTP 201 with `reservationId`, `requestId`, `deliveries`, `totalAllocatedQuantity`, `remainingRequirement`, and `status`. When the reservation has one donor it also returns the legacy `delivery` field.

The older `{ "action":"reserve", "donationId":"...", "requestId":"..." }` body is still accepted. It creates a server-generated operation ID and reserves as many compatible units as available, up to the request's remaining quantity. New clients should submit a stable UUID and explicit allocation quantities.

The maximum is 20 distinct donors per reservation. Each request updates every donation once, updates the NGO request once, creates one delivery per donor, and creates one idempotency marker: 42 DynamoDB actions at the cap. DynamoDB currently allows up to 100 transaction actions, a 4 MB transaction total, and rejects targeting the same item more than once in one transaction. The implementation checks local limits but still relies on DynamoDB to enforce its total item-size limit. See [TransactWriteItems API limits and atomicity](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_TransactWriteItems.html).

### `get_deliveries` and `deliver`

`get_deliveries` returns one record per donor allocation, including `allocatedQuantity`, `deliveredQuantity`, `remainingDeliveryQuantity`, `status`, and `version`.

```json
{"action":"deliver","deliveryId":"DELIVERY#<uuid>","quantity":4,"operationId":"<client-generated UUID reused on retry>"}
```

`quantity` is a positive partial delivery amount no greater than the allocation's remaining delivery quantity. It may be omitted to complete all units still outstanding when the request is first processed. The handler returns HTTP 200 and `{"delivery":Delivery}`. A confirmation transaction updates the delivery, donation, request, and a durable idempotency marker together. A partial confirmation decreases reserved balances and increases delivered/fulfilled balances. It does not reopen already-unreserved request units. The request becomes `FULFILLED` only when its remaining and reserved balances are both zero. A donation can remain `AVAILABLE` while some of its units are reserved or delivered, as long as available units remain.

### `seed_demo`

Request: `{"action":"seed_demo"}`. This action is intentionally omitted from the browser middleware allowlist. It conditionally inserts the deterministic fictional demo rows as one transaction and leaves rows already present unchanged. It does not reset or migrate data. It is intended only for a deliberately chosen direct Lambda test event.

## Data model and legacy compatibility

The table keeps its existing `id` String partition key and no sort key. Entity types are `DONATION`, `REQUEST`, `DELIVERY`, and internal `OPERATION`; `TEST001` is excluded from reads. Amounts are integer DynamoDB Numbers.

Donation invariant:

```text
originalQuantity = availableQuantity + reservedQuantity + deliveredQuantity
```

Request invariant:

```text
requestedQuantity = remainingQuantity + reservedQuantity + fulfilledQuantity
```

Delivery invariant:

```text
allocatedQuantity = remainingDeliveryQuantity + deliveredQuantity
```

`quantity` remains the donation's original quantity, request's requested quantity, or delivery allocation amount. `allocatedQuantity` remains the donation's reserved-plus-delivered amount, the request's reserved-plus-fulfilled amount, or the delivery's original allocation amount. `surplusQuantity` remains present on donation and delivery rows for older consumers; v2 callers should use the explicit balances.

Rows missing the v2 balance fields are normalized at read time from the existing `quantity`, status, `allocatedQuantity`, `surplusQuantity`, and linked delivery rows when present. This is not a migration: reading does not write back. If linked deliveries disagree with legacy allocation totals, or an old donation's allocated amount and recorded surplus do not account for its original quantity, the backend returns a conflict rather than inventing units. Legacy requests marked `FULFILLED` with no allocation value or linked deliveries are treated as fully delivered, matching the old lifecycle semantics. Deterministic demo rows inserted by v2 include the new balances; existing deterministic rows are left as stored.

## Atomicity, stale plans, and retries

All transactions use one dedicated low-level `boto3.client("dynamodb")`; Python values are serialized once with boto3 `TypeSerializer`. The same low-level client is used for reads and writes, and its service object is cached for warm Lambda invocations.

Reservation update conditions check the stored status, original quantity, category, expected version, and any present balance fields. Delivery update conditions check the expected versions and balances. Every successful reservation/delivery advances affected record versions. A stale allocation, insufficient current balance, repeated completed delivery, or competing transaction returns HTTP 409. DynamoDB applies the transaction all-or-nothing; no individual-write fallback exists.

The client supplies a UUID operation ID. The transaction writes an operation marker with a canonical request fingerprint and the saved result. Repeating the same operation and payload returns that result without writing again; reusing its ID for a different payload returns 409. The marker is durable beyond DynamoDB's optional short idempotency-token window. Old single-reservation and delivery request bodies remain accepted, but without a caller-supplied operation ID they cannot provide the same retry guarantee.

## Validation and error codes

- Categories: Blankets, Jackets, Sweaters, Gloves, Socks.
- Localities: Gomti Nagar, Aliganj, Hazratganj, Indira Nagar, Alambagh, Chowk.
- Urgency: HIGH, MEDIUM, LOW.
- New donation and request quantities: integer from 1 to 10,000.
- Reservation: one to 20 unique donation IDs, positive integer per-donor quantities; server verifies the total against current balances.
- Delivery confirmation: positive integer quantity no greater than the delivery's current remainder.

HTTP responses: 200 read/delivery/seed/extraction success; 201 create/reserve success; 400 invalid input; 401 bad or missing demo key; 404 missing entity; 405 wrong method; 409 stale/conflicting operation or inconsistent stored balances; 502 invalid model response; 503 disabled/unavailable extraction or BatchGet retry exhaustion; 504 inference timeout; 500 configuration or internal service error. Internal AWS messages are not returned to the caller.

## Lambda configuration and IAM

Required environment variables:

- `TABLE_NAME=WarmLink`
- `DEMO_KEY=<high-entropy secret configured outside source control>`

Optional Bedrock environment variables:

- `BEDROCK_ENABLED=false` (default; set to `true` only when intentionally enabling extraction).
- `BEDROCK_MODEL_ID=amazon.nova-micro-v1:0` (default model ID; the implementation invokes it in `ap-southeast-2`).

The Lambda role needs these actions on the existing table ARN:

- `dynamodb:Scan` for snapshots, lists, matching, and dashboard.
- `dynamodb:GetItem` for durable idempotency-marker reads and legacy delivery lookup.
- `dynamodb:BatchGetItem` for fresh reservation/delivery records and checking deterministic seed IDs.
- `dynamodb:PutItem` for donations, requests, seed rows, delivery rows, and operation markers.
- `dynamodb:UpdateItem` for transactional donation, request, and delivery updates.

**The v2 backend adds `dynamodb:BatchGetItem`; the existing Lambda role must be checked and granted it if absent.** The transaction does not need a separate `dynamodb:TransactWriteItems` IAM action: permissions for its `Put` and `Update` members are authorized through the underlying `dynamodb:PutItem` and `dynamodb:UpdateItem` actions. This code has no `ConditionCheck` transaction member, so `dynamodb:ConditionCheckItem` is not required. AWS documents these transaction permissions in [Using IAM with DynamoDB transactions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html) and `BatchGetItem`'s table-scoped permission in the [DynamoDB service authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html).

Lambda also needs its normal CloudWatch Logs permissions. The local frontend's AWS profile separately needs permission to invoke the configured Lambda. This repository does not edit any AWS policy or resource.

When enabling the default Nova Micro Converse model, add the following least-privilege statement to the **Lambda execution role**. Converse authorization uses `bedrock:InvokeModel`; `bedrock:Converse` is not an IAM action for this request. The model resource ARN scopes access to `amazon.nova-micro-v1:0` in `ap-southeast-2`:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "WarmLinkInvokeNovaMicro",
    "Effect": "Allow",
    "Action": "bedrock:InvokeModel",
    "Resource": "arn:aws:bedrock:ap-southeast-2::foundation-model/amazon.nova-micro-v1:0"
  }]
}
```

This is a deployment instruction, not a change made by this task. If `BEDROCK_MODEL_ID` is changed, scope a separate permission to that model's resource ARN. Offline extraction tests use mocked outputs and a boto3 `Stubber`; no real Bedrock inference, AWS access, or model quality verification was performed.

## Manual deployment and verification notes

Before using this frontend release, manually deploy the updated single file `backend/lambda_function.py` to the existing Lambda and retain its existing `TABLE_NAME`, `DEMO_KEY`, and DynamoDB permissions. The v2 service still needs `BatchGetItem`. Set `BEDROCK_MODEL_ID=amazon.nova-micro-v1:0` and leave `BEDROCK_ENABLED=false` initially. If you choose to enable real inference, add the model-scoped `bedrock:InvokeModel` statement above to the Lambda execution role, then set `BEDROCK_ENABLED=true` and deploy the Lambda configuration. The frontend release uses its existing Vite middleware and Lambda invoke configuration; there are no new AWS endpoints or resources.

For a manual smoke test, replace `<DEMO_KEY_PLACEHOLDER>` in the console input for `backend/test_events/parse_donation.json` or `parse_request.json` with the configured key without saving it to the repository, invoke the existing Lambda, and confirm a validated extraction response. These parse actions do not access DynamoDB. Enabling them sends one sanitized cue payload to Nova Micro per explicit request and may incur Bedrock charges. The browser middleware accepts `snapshot`, `reserve`, `deliver`, `parse_donation`, and `parse_request` with their allowlisted fields, but continues to reject `seed_demo`. No AWS calls or live model tests were performed by this change.
