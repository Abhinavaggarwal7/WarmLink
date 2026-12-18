# WarmLink

**Share warmth. Match needs. Deliver hope.**

WarmLink coordinates fictional winter essentials donations and NGO requests in Lucknow, India. The React application reads real backend data through a local Vite middleware that invokes the existing Lambda function. The application does not seed or reset data automatically.

## Architecture and deployment status

```text
React browser app
  └─ POST /api (local Vite server middleware)
       └─ AWS SDK for JavaScript v3 InvokeCommand
            └─ WarmLinkBackend Lambda
                 └─ existing WarmLink DynamoDB table
```

The local middleware adds `X-Demo-Key` on the server and invokes only the configured Lambda. AWS credentials and the demo key are not bundled into browser JavaScript. The development server binds to `127.0.0.1:5173`, checks the request host and browser origin, and accepts JSON POSTs up to 32 KiB.

This repository contains the v2 transactional backend, Phase 5 relief map, and Phase 6 AI-assisted form extraction. The deployed AWS version is not verified by the repository. Before using v2 features, confirm the deployed Lambda includes the current code and its role has `dynamodb:BatchGetItem`. AI extraction is disabled until `BEDROCK_ENABLED=true` is configured on that Lambda and its role is granted the model permission below. No AWS deployment or live model request is part of the offline verification. The repository does not create or alter AWS resources. The middleware is local-development only; a public or shared frontend needs a separately secured server-side API layer.

## Local setup

Use Node.js 20 or later and an AWS CLI profile that can invoke the configured Lambda.

```bash
cd frontend
npm install
cp .env.example .env.local
```

Configure `frontend/.env.local` on the local machine:

```dotenv
AWS_REGION=ap-southeast-2
AWS_PROFILE=warmlink
LAMBDA_FUNCTION_NAME=WarmLinkBackend
DEMO_KEY=replace_with_the_value_configured_on_lambda
```

Keep the real `DEMO_KEY` private. The root `.gitignore` excludes `.env.local`; do not add a `VITE_` prefix to secrets. Start Vite with an authenticated CLI profile:

```bash
aws login --profile warmlink
npm run dev
```

Open **http://127.0.0.1:5173**. The middleware rejects `localhost` and other host names. If the AWS login session expires, authenticate again and restart Vite. The local AWS identity needs permission to invoke the configured Lambda. The frontend integration does not use API Gateway or a Lambda Function URL.

## Commands

Run frontend commands in `frontend/`:

```bash
npm run dev
npm run build
npm test
npm audit
```

Install backend test dependencies and run Python tests from the repository root:

```bash
python3 -m pip install -r backend/requirements-test.txt
python3 -m unittest discover -s tests -v
```

Middleware tests use mocked Lambda responses. Backend tests use an in-memory DynamoDB double and boto3 `Stubber`; neither suite contacts AWS.

## Version 2 behaviour

- Donations conserve `originalQuantity` across available, reserved, and delivered balances. A donated unit can be split across requests; unused available units remain matchable.
- Requests conserve `requestedQuantity` across remaining, reserved, and fulfilled balances. Reserved units are not reported as delivered.
- Matching processes requests by urgency, age, and ID. For each request it prefers the same locality, then exact quantity, smallest sufficient inventory, or largest available partial contribution. Recommendations use a temporary ledger and do not write to DynamoDB. This is an explainable deterministic greedy plan, not a mathematical optimum.
- A multi-donor reservation re-reads records, checks versions and balances, and updates every donation, the request, its delivery records, and an idempotency marker in one DynamoDB transaction. The cap is 20 donors (42 transaction actions maximum).
- Each donor delivery can be confirmed independently and in partial quantities. A request becomes fulfilled only after every requested unit has actually been delivered.
- The frontend requests one uncached backend snapshot for its dashboard, tables, matches, and deliveries. Warm Lambda invocations reuse a low-level boto3 client. Inventory itself is never cached. No performance benchmark has been run.
- Legacy MVP records are normalized when read. No migration or existing-row rewrite is performed. Inconsistent legacy balances are rejected instead of guessed.

## Relief map

The **Relief map** view uses the same Phase 4 snapshot already loaded by the frontend; changing map filters and selecting localities or matches makes no additional backend or AWS requests. It groups available donation balances by donor locality and outstanding, reserved, and delivered request balances by NGO locality. Active deliveries are shown as activity at their pickup and destination localities, without adding delivery quantities a second time to inventory totals.

Leaflet is loaded only when the map view is opened. The map uses the standard OpenStreetMap raster tiles at `https://tile.openstreetmap.org/{z}/{x}/{y}.png`, displays the required visible OpenStreetMap attribution, and does not prefetch tiles. The browser handles tile caching using the server's HTTP cache headers. The OpenStreetMap Foundation tile service is best-effort and has no availability guarantee; follow its [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) and plan a suitable tile service before operating a high-traffic public deployment.

Map markers use rounded, approximate centers for Gomti Nagar, Aliganj, Hazratganj, Indira Nagar, Chowk, and Alambagh. Coordinates and their OpenStreetMap-derived source references are maintained in `frontend/src/map/localityCoordinates.js`. They represent neighborhoods, not donor pickup addresses. Records with an unrecognized locality remain in an unmapped summary and are not assigned invented coordinates. Dashed match links represent approximate allocation links between localities; they are not driving routes or travel-time estimates. If tiles fail, the locality list and map details remain available.

## AI-assisted form filling

Donation and NGO request forms include an optional **Fill with AI** panel for English, Hindi, and Hinglish. An explicit **Extract details** click makes one authenticated `parse_donation` or `parse_request` call through the existing middleware and Lambda. Extraction is disabled by default. Only recognized category, locality, quantity, unit, and urgency cues are sent to Bedrock; arbitrary free text, names, phone numbers, and address details are filtered out before inference. Existing records are never sent to the model, and extraction performs no DynamoDB read or write. If input is multi-category, the form asks for clarification.

Extracted values remain editable, missing fields are highlighted, and the user must submit through the existing validated creation form. Examples only populate the text area; typing, page load, and examples do not call Bedrock. Manual entry remains available when Bedrock is disabled, unavailable, throttled, or times out. Lambda uses the Bedrock Runtime Converse API in `ap-southeast-2` with `amazon.nova-micro-v1:0`, a 500-character input cap, 200-token output cap, temperature 0, bounded timeouts, and no SDK inference retries.

Configure these environment variables on Lambda:

```dotenv
BEDROCK_ENABLED=false
BEDROCK_MODEL_ID=amazon.nova-micro-v1:0
```

To enable extraction for the default model, the Lambda execution role needs only `bedrock:InvokeModel` on this model resource (Converse uses this IAM action):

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

This policy is documentation only; no IAM changes were made. Changing `BEDROCK_MODEL_ID` requires a corresponding model resource grant. Offline tests use mocked Converse responses and botocore `Stubber` request validation; they do not contact Bedrock or validate real model quality.

See [backend/API.md](backend/API.md) for endpoint contracts, DynamoDB fields, transaction behaviour, and Lambda IAM requirements.

## Project layout

```text
WarmLink/
├── frontend/
│   ├── server/lambdaApi.js       # Local middleware and Lambda invocation
│   ├── server/lambdaApi.test.js  # Offline middleware tests
│   ├── src/App.jsx               # Responsive React application
│   ├── src/map/                  # Lazy Leaflet map, locality centers, aggregation and tests
│   ├── src/services/api.js       # Same-origin frontend API client
│   └── .env.example              # Safe configuration placeholders
├── backend/
│   ├── lambda_function.py        # Lambda handler, DynamoDB operations, optional Bedrock extraction
│   ├── API.md                    # Contracts, schema, and deployment notes
│   └── test_events/              # Console event templates with placeholder keys
└── tests/test_backend.py         # Offline backend and boto3 serialization tests
```

## AI tool disclosure

OpenAI Codex was used to assist with implementation, code review, and documentation. Project contributors should review and validate the work before deployment.
