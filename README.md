# WarmLink

**Share warmth. Match needs. Deliver hope.**

WarmLink helps communities coordinate winter clothing and blanket donations with NGO requests in Lucknow. It tracks supply and need, proposes explainable multi-donor allocations, records partial deliveries, and gives coordinators an approximate locality-level relief map.

## The problem and solution

Small relief efforts often coordinate donations and urgent needs across messages and spreadsheets. That makes it difficult to see what is still available, avoid allocating the same items twice, or track partial fulfilment. WarmLink brings donors, NGOs, and coordinators into one workflow with explicit inventory balances and an auditable allocation process.

## Architecture

```mermaid
flowchart LR
  Browser[React SPA\nLeaflet relief map]
  Auth[Cognito User Pool\nmanaged login + PKCE]
  API[API Gateway HTTP API\nJWT authorizer, payload 2.0]
  Lambda[WarmLink Lambda\nvalidation, RBAC, matching]
  DB[(DynamoDB\nWarmLink table)]
  Bedrock[Amazon Bedrock\nNova Micro Converse]
  OSM[OpenStreetMap tiles]

  Browser -->|sign in| Auth
  Browser -->|Bearer access token| API
  API -->|trusted authorizer claims| Lambda
  Lambda -->|snapshot and atomic transactions| DB
  Lambda -->|explicit AI extraction only| Bedrock
  Browser -->|map tiles + attribution| OSM
```

The local development path uses Vite middleware to invoke the existing Lambda with a server-side AWS profile and demo key. Production uses Cognito access tokens through an API Gateway HTTP API JWT authorizer. The browser contains only public Cognito identifiers and URLs; it never contains AWS credentials or a client secret. Do not expose a Lambda Function URL.

## Main capabilities

- **Donation and request tracking:** conserved available, outstanding, reserved, and delivered balances, including partial deliveries.
- **Deterministic matching:** requests are ordered by urgency, age, and ID. For each request, available donations are preferred by same locality, exact quantity, smallest sufficient quantity, then largest partial quantity, with IDs breaking ties. A temporary ledger prevents reuse of the same units in recommendations. This is an explainable greedy plan, not a globally optimal solver.
- **Atomic allocation:** a reservation re-reads current records, checks versions and balances, then updates all donor records, the request, one delivery per donor, and an idempotency marker in a single DynamoDB transaction. Retries with the same operation ID return the saved result. Partial delivery confirmation updates delivery, donation, request, and its operation marker transactionally.
- **Multilingual AI-assisted entry:** an explicit user action can extract one category, quantity, locality, and request urgency from English, Hindi, or Hinglish. Amazon Nova Micro receives only recognized evidence cues, never database records or personal details. Server-side validation runs before extracted values appear in editable fields. AI never submits a record; the user reviews and confirms through the normal form.
- **Interactive relief map:** a lazy-loaded Leaflet map groups the existing snapshot by approximate locality centers in Lucknow. Filters and match links make no additional AWS calls. Allocation links are approximate locality connections, not routes. OpenStreetMap tiles and visible attribution follow the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/); an origin-only referrer policy protects callback URLs, and a locality-list view remains available when tiles are blocked.
- **Role-based access:** Cognito groups `NGO` and `COORDINATOR` are administrator assigned. Self-registered users default to donor. The Lambda validates trusted API Gateway claims and derives record ownership from Cognito `sub`; the UI does not enforce security by itself.

## Deployment

See [Cognito and API Gateway setup](docs/COGNITO_SETUP.md) for production authentication and [the API guide](backend/API.md) for permissions and optional Amazon Bedrock configuration.

## Run locally

Requirements: Node.js 20 or later, Python 3, and an AWS CLI profile authorized to invoke the configured Lambda.

```bash
cd frontend
npm install
cp .env.example .env.local
```

Set the local-only values in the ignored `frontend/.env.local` file. Use `VITE_AUTH_MODE=local`, `AWS_REGION=ap-southeast-2`, `AWS_PROFILE=warmlink`, `LAMBDA_FUNCTION_NAME=WarmLinkBackend`, and a `DEMO_KEY` matching the Lambda's local-mode setting. Keep the key out of source control. Then:

```bash
aws login --profile warmlink
npm run dev
```

Open `http://127.0.0.1:5173`. Local mode is for development only. Production requires `VITE_AUTH_MODE=cognito`, complete public Cognito settings, and the deployed Cognito-authorized API. The checked-in `frontend/.env.example` contains placeholders; do not copy real secrets into it.

For Python tests, install `backend/requirements-test.txt` and run from the repository root:

```bash
python3 -m pip install -r backend/requirements-test.txt
python3 -m unittest discover -s tests -v
```

Frontend commands (run in `frontend/`):

```bash
npm test
npm run build
npm audit
```

Tests use mocked Lambda, in-memory DynamoDB, and botocore `Stubber` responses. They do not contact AWS or invoke Bedrock.

## Project layout

```text
backend/lambda_function.py       Lambda API, transactions, matching, Bedrock extraction, RBAC
backend/API.md                   API contract, data invariants, permissions, and operations
backend/test_events/             Safe local event templates with placeholder credentials
frontend/server/                 Local Vite middleware and tests
frontend/src/auth/               Cognito PKCE session and managed-login flow
frontend/src/map/                Lazy map, locality coordinates, aggregation, and tests
tests/                           Offline Python backend and Cognito authorization tests
docs/COGNITO_SETUP.md            Cognito, API Gateway and access checks
```

## AI tool disclosure

ChatGPT and OpenAI Codex were used to assist with implementation, review, and documentation. Contributors should review and validate the generated work before deployment.
