# WarmLink

**Share warmth. Match needs. Deliver hope.**

WarmLink is a responsive winter essentials coordination dashboard for a Lucknow, India demo. Its React frontend reads and updates the existing Lambda and DynamoDB backend through a local Vite server middleware. The interface uses fictional sample records already present in the configured table; it does not seed or reset records automatically.

## Architecture

```text
React browser app
  └─ POST /api (same-origin, local Vite server)
       └─ AWS SDK for JavaScript v3 InvokeCommand
            └─ WarmLinkBackend Lambda
                 └─ existing WarmLink DynamoDB table
```

The Node middleware constructs a Lambda Function URL v2-compatible event, adds `X-Demo-Key` server-side, and invokes only the configured `LAMBDA_FUNCTION_NAME`. AWS credentials and `DEMO_KEY` are not included in browser JavaScript. The frontend reads dashboard statistics, lists and recommendations from Lambda; matching and reservation rules remain in the backend.

The development server binds to `127.0.0.1:5173`. It validates the local host and browser origin and limits API requests to JSON POSTs of at most 32 KiB. The middleware is for local development only. A production or shared deployment needs a separately secured server-side API layer; the built static frontend and Vite preview do not provide `/api`.

## Local setup

Use Node.js 20 or later and an existing AWS CLI profile named `warmlink` with permission to invoke the deployed `WarmLinkBackend` function. No access keys are needed in this project.

```bash
cd frontend
npm install
cp .env.example .env.local
```

Set the server-side values in `frontend/.env.local`:

```dotenv
AWS_REGION=ap-southeast-2
AWS_PROFILE=warmlink
LAMBDA_FUNCTION_NAME=WarmLinkBackend
DEMO_KEY=replace_with_the_value_configured_on_lambda
```

Keep the real `DEMO_KEY` private. The root `.gitignore` excludes `.env.local`; do not add a `VITE_` prefix to any secret.

Sign in with the temporary browser-based AWS CLI login and start Vite:

```bash
aws login --profile warmlink
npm run dev
```

Open **http://127.0.0.1:5173**. Use this exact host; `localhost` is rejected by the local middleware. AWS’s login provider supplies short-lived credentials to the SDK and refreshes them while its login session remains valid. If the session expires, run `aws login --profile warmlink` again and restart Vite. See [AWS login credentials](https://docs.aws.amazon.com/sdkref/latest/guide/feature-login-credentials.html) and [JavaScript SDK credential providers](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html).

The local AWS identity must already be allowed to invoke the configured Lambda function. This project does not create resources, change IAM permissions, deploy code, or use API Gateway or a Lambda Function URL for frontend traffic.

## Commands

Run from `frontend/`:

```bash
npm run dev
npm run build
npm test
npm audit
```

Run the backend unit tests from the repository root:

```bash
python3 -m pip install -r backend/requirements-test.txt
python3 -m unittest discover -s tests -v
```

The middleware tests inject mocked Lambda responses and do not invoke AWS. The Python tests use in-memory records and botocore `Stubber` for offline request serialization checks.

## Backend workflow

The Lambda supports `dashboard`, `get_donations`, `add_donation`, `get_requests`, `add_request`, `matches`, `reserve`, `get_deliveries`, and `deliver`. `seed_demo` is for direct administrative testing only and is not exposed through the browser API.

Reservation uses one DynamoDB transaction to conditionally update the donation and request and create a delivery. If another action reserves the pair first, the backend returns HTTP 409; WarmLink refreshes affected data and reports that the recommendation is no longer available. Delivery completion also uses an atomic transaction to update the donation, request and delivery. Donation surplus is tracked separately and is not counted as delivered. See [backend/API.md](backend/API.md) for the request and response contract, schema and Lambda setup details.

The application UI keeps fictional sample data disclosure in its footer. No public frontend deployment is included.

## Project structure

```text
WarmLink/
├── frontend/
│   ├── server/lambdaApi.js       # Local Vite middleware and AWS Lambda invocation
│   ├── server/lambdaApi.test.js  # Mocked middleware tests; no AWS calls
│   ├── src/App.jsx               # React application and existing UI
│   ├── src/services/api.js       # Browser-side same-origin /api client
│   ├── .env.example              # Safe local configuration placeholders
│   └── vite.config.js            # Local host, port and middleware configuration
├── backend/
│   ├── lambda_function.py        # Python Lambda handler
│   ├── API.md                    # Backend contract and manual setup guidance
│   └── test_events/              # Console event templates with placeholder keys
└── tests/test_backend.py         # Python backend tests
```

## AI tool disclosure

OpenAI Codex was used to assist with implementation, code review, and documentation. Project contributors should review and validate the work before deployment.
