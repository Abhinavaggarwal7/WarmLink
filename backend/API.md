# WarmLink Lambda API

Phase 2 backend for the Lucknow WarmLink demo. This service uses the existing `WarmLink` DynamoDB table. It creates no resources and makes no public endpoint configuration. The frontend remains on localStorage until Phase 3.

## Invocation

Configure the Lambda Function URL to require **AWS_IAM** authentication. The application handler also requires `X-Demo-Key`; both controls must pass. Do not choose unauthenticated (`NONE`) Function URL access for a real deployment. This handler does not set broad CORS permissions; if a later browser integration needs CORS, allow only the exact trusted frontend origin in Function URL configuration.

Send one JSON object to the single `POST /` endpoint. Lambda Function URL payload format **2.0** is supported. The same operations can be run in the Lambda console with a v2-shaped event or a direct event containing `action`, `headers`, and `body`.

Common headers:

```http
Content-Type: application/json
X-Demo-Key: <value of the Lambda DEMO_KEY environment variable>
```

Responses use `{ "statusCode": number, "headers": {"content-type":"application/json"}, "body": "<JSON string>" }`. A successful JSON payload is inside `body`. Errors use `{ "error": "request_error|unauthorized|internal_error", "message": "..." }`.

## Actions

### `dashboard`

Request:

```json
{"action":"dashboard"}
```

Response body contains records calculated from DynamoDB:

```json
{
  "stats": {
    "availableDonationUnits": 153,
    "outstandingRequestedUnits": 124,
    "reservedUnits": 10,
    "deliveredUnits": 17,
    "unallocatedSurplusUnits": 0
  },
  "categoryBreakdown": [
    {"category":"Blankets","donatedUnits":47,"requestedUnits":50}
  ],
  "recentActivities": [
    {"id":"activity:DELIVERY#...","text":"Delivery to Nayi Disha NGO reserved","at":"2026-12-14T00:00:00.000Z"}
  ],
  "urgentRequirements": [
    {"id":"REQUEST#...","ngo":"Sahara Community Shelter","category":"Blankets","quantity":20,"locality":"Gomti Nagar","urgency":"HIGH","status":"OPEN"},
    {"id":"REQUEST#...","ngo":"Roshan Raat Initiative","category":"Jackets","quantity":14,"locality":"Chowk","urgency":"HIGH","status":"OPEN"}
  ]
}
```

Numbers above illustrate the seed dataset. `categoryBreakdown` always includes each supported category. `recentActivities` and `urgentRequirements` are capped at 10 records.

### `get_donations`

Request: `{"action":"get_donations"}`

Response body: `{"donations":[Donation, ...]}`. Records include `id`, `entityType`, `donor`, `category`, integer `quantity`, `allocatedQuantity`, `surplusQuantity`, `locality`, `status`, and UTC ISO `createdAt`.

### `add_donation`

Request:

```json
{"action":"add_donation","donor":"Asha Verma","category":"Blankets","quantity":12,"locality":"Gomti Nagar"}
```

Response: HTTP 201 and `{"donation": Donation}`. New donation status is `AVAILABLE`.

### `get_requests`

Request: `{"action":"get_requests"}`

Response body: `{"requests":[Request, ...]}`. Request records include `id`, `entityType`, `ngo`, `category`, integer `quantity`, `locality`, `urgency`, `status`, and UTC ISO `createdAt`.

### `add_request`

Request:

```json
{"action":"add_request","ngo":"Sahara Community Shelter","category":"Blankets","quantity":20,"locality":"Gomti Nagar","urgency":"HIGH"}
```

Response: HTTP 201 and `{"request": Request}`. New request status is `OPEN`.

### `matches`

Request: `{"action":"matches"}`

Response body: `{"matches":[{"donation":Donation,"request":Request,"allocatedQuantity":20,"surplusQuantity":4,"explanations":["Exact category match: Blankets","Same locality","High urgency","4 surplus units"]}]}`. Only available donations and open requests appear. Each donation and request appears at most once in the recommendation list.

### `reserve`

Request (the caller supplies IDs only; all fields and quantities are re-read from DynamoDB):

```json
{"action":"reserve","donationId":"DONATION#<uuid>","requestId":"REQUEST#<uuid>"}
```

Response: HTTP 201 and `{"delivery": Delivery}`. A successful delivery starts with status `RESERVED`. It records `quantity` and `allocatedQuantity` as the request allocation and records `surplusQuantity` separately.

### `get_deliveries`

Request: `{"action":"get_deliveries"}`

Response body: `{"deliveries":[Delivery, ...]}`. Delivery fields include `id`, `entityType`, `donationId`, `requestId`, `donor`, `ngo`, `category`, `quantity`, `allocatedQuantity`, `surplusQuantity`, `pickupLocality`, `destinationLocality`, `reservedAt`, `status`, and, when complete, `deliveredAt`.

### `deliver`

Request: `{"action":"deliver","deliveryId":"DELIVERY#<uuid>"}`

Response: HTTP 200 and `{"delivery": Delivery}` after the donation becomes `DELIVERED`, request becomes `FULFILLED`, and delivery becomes `DELIVERED` atomically.

### `seed_demo`

Request: `{"action":"seed_demo"}`

Response: `{"inserted":21,"recordsPresentOrAdded":21,"message":"Demo records seeded idempotently; existing records were left unchanged."}`. The dataset has 10 donations, 8 requests and 3 matching deliveries (one reserved, two delivered). Missing deterministic records are inserted together in one conditional transaction, so an interrupted seed cannot leave a partial set from that invocation. Existing records are never overwritten; there is no destructive reset action.

## Status codes

- `200`: read, dashboard, delivery completion or seed succeeded.
- `201`: donation, request or reservation created.
- `400`: malformed JSON, unknown action, missing fields or invalid values.
- `401`: absent or incorrect `X-Demo-Key`.
- `404`: donation, request or delivery ID not found.
- `405`: method other than POST/OPTIONS.
- `409`: stale/duplicate reservation, incompatible or insufficient pair, duplicate delivery completion, or conditional-write conflict.
- `500`: missing backend configuration or internal AWS error. Internal AWS details are only written to CloudWatch logs, never returned to the caller.

## DynamoDB schema

One existing table with partition key `id` (String) and no sort key. `entityType` is `DONATION`, `REQUEST`, or `DELIVERY`. IDs are `<ENTITY>#<UUID>` (seed IDs use UUIDv5 for deterministic idempotency). Records use UTC ISO-8601 strings. Quantities are DynamoDB numbers. `TEST001` is ignored by reads and matching.

Donation lifecycle: `AVAILABLE` → `RESERVED` → `DELIVERED`. Request lifecycle: `OPEN` → `RESERVED` → `FULFILLED`. Delivery lifecycle: `RESERVED` → `DELIVERED`. The MVP allocates one whole donation to one request. `allocatedQuantity` is the amount committed to the request; `surplusQuantity = donation.quantity - allocatedQuantity` remains separate and is never counted as delivered. Dashboard reserved and delivered totals sum delivery allocations, not full donation quantities.

## Matching order

Candidates must have exact category equality, an `AVAILABLE` donation, an `OPEN` request, and enough units. The deterministic sort is: urgency HIGH, MEDIUM, LOW; same locality; smallest surplus; oldest request timestamp; request ID; donation ID. A greedy one-to-one pass prevents a donation or request from appearing twice. Explanations describe category, locality, urgency and allocation/surplus. No generated score is used.

## Atomicity and concurrency

`reserve` reads both records to validate the requested pair, then submits one DynamoDB `TransactWriteItems` call. Conditional updates require the prior statuses, unchanged expected quantities and matching category; a conditional put creates the delivery only if its ID is unused. Transaction cancellation returns HTTP 409. Concurrent attempts cannot both change the same AVAILABLE/OPEN records.

`deliver` uses one transaction with conditional updates to donation, request and delivery. It requires RESERVED states and the recorded allocation/surplus values. A repeated or racing completion receives 409, so delivery counts cannot be incremented twice.

## Environment variables and permissions

Required Lambda environment variables:

- `TABLE_NAME=WarmLink`
- `DEMO_KEY=<long random secret value>`

The function execution role needs these table-scoped actions:

- `dynamodb:GetItem` for reservation and delivery validation reads.
- `dynamodb:Scan` for dashboard, lists and matching.
- `dynamodb:PutItem` for new donations, requests, seed records and the transactional delivery `Put`.
- `dynamodb:UpdateItem` for the transactional donation, request and delivery updates.

IAM authorizes the `Put` and `Update` members inside `TransactWriteItems` through those underlying item actions; there is no separate `dynamodb:TransactWriteItems` IAM action to add. `dynamodb:ConditionCheckItem` is required only for a transaction `ConditionCheck` member, which this implementation does not use. The existing `ConditionCheckItem` grant can remain but is not needed by this code. Scope data permissions to the existing table ARN. CloudWatch Logs permissions are also needed for Lambda logging. See [AWS: Using IAM with DynamoDB transactions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html) and the [DynamoDB service authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html).

## Lambda console setup and test events

1. Open the existing `WarmLinkBackend` function; choose Python 3.12.
2. Copy all of `lambda_function.py` into the inline editor. Set handler to `lambda_function.lambda_handler`.
3. Set `TABLE_NAME` and `DEMO_KEY` in Lambda environment variables. Store a high-entropy key and keep it out of source control and logs.
4. Verify the role has the listed underlying item actions on the existing table ARN. Do not add a `dynamodb:TransactWriteItems` action; AWS evaluates transaction members using `PutItem` and `UpdateItem` permissions.
5. For a Function URL, keep authorization set to `AWS_IAM`; do not enable unauthenticated public access. The signed IAM request still needs the `X-Demo-Key` header. No AWS resources are created by this project and no deployment was performed here.
6. Run console tests below by replacing the placeholder header with a temporary test value matching `DEMO_KEY`. Console tests invoke the Lambda directly and do not need Function URL IAM signing.

**Dashboard test event**

```json
{"version":"2.0","routeKey":"POST /","rawPath":"/","headers":{"content-type":"application/json","x-demo-key":"<DEMO_KEY_PLACEHOLDER>"},"requestContext":{"http":{"method":"POST","path":"/"}},"body":"{\"action\":\"dashboard\"}","isBase64Encoded":false}
```

**Seed test event**

```json
{"version":"2.0","routeKey":"POST /","rawPath":"/","headers":{"content-type":"application/json","x-demo-key":"<DEMO_KEY_PLACEHOLDER>"},"requestContext":{"http":{"method":"POST","path":"/"}},"body":"{\"action\":\"seed_demo\"}","isBase64Encoded":false}
```

**Matches test event**

```json
{"version":"2.0","routeKey":"POST /","rawPath":"/","headers":{"content-type":"application/json","x-demo-key":"<DEMO_KEY_PLACEHOLDER>"},"requestContext":{"http":{"method":"POST","path":"/"}},"body":"{\"action\":\"matches\"}","isBase64Encoded":false}
```

Do not paste real secrets into this documentation or commit them.
