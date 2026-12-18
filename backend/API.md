# WarmLink Lambda API

The backend uses a `WarmLink` DynamoDB table with a String partition key `id` and no sort key. See [Cognito and API Gateway setup](../docs/COGNITO_SETUP.md) for authentication. Bedrock extraction requires `BEDROCK_ENABLED=true`.

In local development, the React frontend calls Lambda through the Vite middleware with AWS SDK for JavaScript `InvokeCommand`. The middleware creates a payload-format 2.0-shaped event and supplies `X-Demo-Key` server-side. Production is prepared for an API Gateway HTTP API JWT authorizer with payload format 2.0; the browser sends Cognito access tokens to API Gateway. Do not expose a public Lambda Function URL. See [manual Cognito and API Gateway setup](../docs/COGNITO_SETUP.md) for deployment steps.

## Invocation and response envelope

`AUTH_MODE` selects authentication. `local` requires `X-Demo-Key`, matching `DEMO_KEY`, and is for local Vite development. `cognito` requires API Gateway HTTP API payload format 2.0 and trusted JWT authorizer claims. Missing or unknown modes fail closed. A direct Lambda console event does not contain trusted Cognito claims and is not a valid production invocation.

The handler returns:

```json
{"statusCode":200,"headers":{"content-type":"application/json"},"body":"<JSON string>"}
```

Successful action data is inside the decoded `body`. Internal DynamoDB errors are logged in sanitized form and returned as a generic HTTP 500 response.

## Authentication, roles, and ownership

In Cognito mode, API Gateway's JWT authorizer validates token signature, issuer, expiry, and audience. Lambda requires `event.version == "2.0"`, reads `requestContext.authorizer.jwt.claims`, and checks configured `iss`, `client_id`, `token_use == "access"`, `exp`, and a non-empty `sub`. Lambda does not read role, owner, or user IDs from request bodies or headers. Lambda relies on API Gateway for JWT signature validation; restrict direct Lambda invocation to the configured API route so untrusted callers cannot fabricate authorizer context.

The role is derived only from the signed `cognito:groups` claim. API Gateway can expose JWT claim values as strings, so Lambda accepts the groups claim as a native string array, a JSON-encoded array, or the bracketed string representation used by the HTTP API authorizer. An absent, empty, malformed, or unrecognized groups claim grants only the default `DONOR` role. Exact `NGO` and `COORDINATOR` entries are required for those roles. Only administrators assign the privileged groups. Browser group data only controls navigation; Lambda checks every action.

Authentication rejections emit a sanitized `warmlink_auth_rejected` CloudWatch warning with a fixed failure reason and types of selected claims, never claim values, tokens, subject IDs, or request headers. Non-array group representations are logged by type and format only when normalized.

| Role | Actions |
| --- | --- |
| `DONOR` | Snapshot, dashboard, own donations, create donation, donation extraction, own deliveries |
| `NGO` | Snapshot, dashboard, own requests, create request, request extraction, related deliveries |
| `COORDINATOR` | All operational reads and writes, matching, reservation, delivery confirmation |

`seed_demo` is available only in `AUTH_MODE=local`, and remains omitted from the browser middleware allowlist. Production always forbids it.

New Cognito donations/requests store `ownerSub` from the verified `sub`; new reservation deliveries copy `donorSub` and `ngoSub` from related records when those owners exist. Client-supplied owner/role fields are ignored. Donor/NGO snapshots and lists are filtered by owner; aggregate dashboard statistics remain community-wide while activity, urgency details and other users' rows are omitted. Coordinators see all records. Ownerless legacy records and historical deliveries are never assigned to users and remain coordinator-only. Filtering currently follows table scans, so it does not reduce DynamoDB read capacity and adds no index or schema migration.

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

Returns frontend read views from one uncached table snapshot. The response has `dashboard`, `donations`, `requests`, `matches`, and `deliveries` keys. Coordinators receive all records. Donors/NGOs receive only owned records and related deliveries, empty matches, and aggregate anonymous dashboard statistics. The local frontend uses this action for initial load and refreshes. `dashboard`, `get_donations`, `get_requests`, `matches`, and `get_deliveries` remain available with the same role restrictions.

### `dashboard`

Request: `{"action":"dashboard"}`. Donor/NGO responses retain aggregate `stats` and `categoryBreakdown` but return empty `recentActivities` and `urgentRequirements` to avoid exposing names or other users' request details.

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

`get_donations` returns `{"donations":[Donation,...]}`. Donors receive only their own donations, coordinators receive all donations, and NGOs are forbidden. Each row includes legacy `quantity`, `allocatedQuantity`, and `surplusQuantity` plus normalized `originalQuantity`, `availableQuantity`, `reservedQuantity`, `deliveredQuantity`, and `version`.

```json
{"action":"add_donation","donor":"Asha Verma","category":"Blankets","quantity":12,"locality":"Gomti Nagar"}
```

`add_donation` returns HTTP 201 with `{"donation":Donation}` and is available to donors/coordinators. Cognito ownership comes from the verified principal, regardless of owner/role fields in the body. Starting balances are original=12, available=12, reserved=0, delivered=0, version=0.

### `get_requests` and `add_request`

`get_requests` returns `{"requests":[Request,...]}`. NGOs receive only their own requests, coordinators receive all requests, and donors are forbidden. Each row includes legacy `quantity` and `allocatedQuantity` plus normalized `requestedQuantity`, `remainingQuantity`, `reservedQuantity`, `fulfilledQuantity`, and `version`.

```json
{"action":"add_request","ngo":"Sahara Community Shelter","category":"Blankets","quantity":20,"locality":"Gomti Nagar","urgency":"HIGH"}
```

`add_request` returns HTTP 201 with `{"request":Request}` and is available to NGOs/coordinators. Cognito ownership comes from the verified principal. It starts with remaining=20, reserved=0, fulfilled=0, version=0.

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

`get_deliveries` returns one record per donor allocation, including `allocatedQuantity`, `deliveredQuantity`, `remainingDeliveryQuantity`, `status`, and `version`. Donors receive deliveries where their `donorSub` matches; NGOs receive those where `ngoSub` matches; coordinators receive all. Ownerless historical deliveries are coordinator-only. `deliver` is coordinator-only.

```json
{"action":"deliver","deliveryId":"DELIVERY#<uuid>","quantity":4,"operationId":"<client-generated UUID reused on retry>"}
```

`quantity` is a positive partial delivery amount no greater than the allocation's remaining delivery quantity. It may be omitted to complete all units still outstanding when the request is first processed. The handler returns HTTP 200 and `{"delivery":Delivery}`. A confirmation transaction updates the delivery, donation, request, and a durable idempotency marker together. A partial confirmation decreases reserved balances and increases delivered/fulfilled balances. It does not reopen already-unreserved request units. The request becomes `FULFILLED` only when its remaining and reserved balances are both zero. A donation can remain `AVAILABLE` while some of its units are reserved or delivered, as long as available units remain.

### `seed_demo`

Request: `{"action":"seed_demo"}`. This action is omitted from the browser middleware allowlist and forbidden in Cognito production mode. In local mode it conditionally inserts the deterministic fictional demo rows as one transaction and leaves present rows unchanged. It does not reset or migrate data and is intended for a deliberately chosen local-mode test event.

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

HTTP responses: 200 read/delivery/seed/extraction success; 201 create/reserve success; 400 invalid input; 401 missing/invalid authentication; 403 authenticated role lacks permission; 404 missing entity; 405 wrong method; 409 stale/conflicting operation or inconsistent stored balances; 502 invalid model response; 503 disabled/unavailable extraction or BatchGet retry exhaustion; 504 inference timeout; 500 configuration or internal service error. Internal AWS messages are not returned to the caller.

## Lambda configuration and IAM

For local development mode:

- `AUTH_MODE=local`
- `TABLE_NAME=WarmLink`
- `DEMO_KEY=<high-entropy local-only secret configured outside source control>`

For production API Gateway mode:

- `AUTH_MODE=cognito`
- `TABLE_NAME=WarmLink`
- `COGNITO_ISSUER=https://cognito-idp.<region>.amazonaws.com/<user-pool-id>`
- `COGNITO_APP_CLIENT_ID=<public-app-client-id>`

Production does not use `DEMO_KEY`; it will not accept it as a fallback. The HTTP API JWT authorizer must be configured with the same issuer and public app client ID and invoke Lambda using payload format 2.0. See the [manual deployment guide](../docs/COGNITO_SETUP.md) for Cognito, API Gateway, CORS, frontend variables, and restricted Lambda invocation configuration.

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

Before using this frontend release, deploy the updated single file `backend/lambda_function.py` to the existing Lambda and configure the chosen auth mode. In production set `AUTH_MODE=cognito`, `TABLE_NAME`, `COGNITO_ISSUER`, and `COGNITO_APP_CLIENT_ID`; create an API Gateway HTTP API JWT authorizer and route as described in the manual setup guide. Preserve the table-scoped DynamoDB actions above. Set `BEDROCK_MODEL_ID=amazon.nova-micro-v1:0` and keep `BEDROCK_ENABLED=false` unless you intentionally enable model use. If enabled, add the model-scoped `bedrock:InvokeModel` statement above. Deploy the frontend with the public Cognito/API URLs in the `VITE_` variables. No migration is required, but existing ownerless rows will be coordinator-only.

For local mode only, a direct Lambda test event can include `X-Demo-Key` and use the placeholder templates in `backend/test_events/`; do not commit a real key into an event file. Cognito production events must come through API Gateway and its JWT authorizer. Offline tests use fake claims and do not validate live Cognito/API Gateway configuration. Bedrock tests are mocked and no live model request is part of this repository change.
