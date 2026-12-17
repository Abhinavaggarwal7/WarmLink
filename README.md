# WarmLink

**Share warmth. Match needs. Deliver hope.**

WarmLink is a responsive winter essentials coordination dashboard for a Lucknow, India demo. The frontend currently uses localStorage; Phase 2 adds a separately testable Python Lambda backend for later manual integration. No cloud resources are created or deployed by this repository.

## Run the frontend

```bash
cd frontend
npm install
npm run dev
```

Build and preview:

```bash
npm run build
npm run preview
```

## Run backend tests

```bash
python3 -m unittest discover -s tests -v
```

The tests use an in-memory DynamoDB mock and do not make AWS calls. `boto3` is provided by the Python 3.12 Lambda runtime; the local test file stubs the SDK imports.

## Structure

```text
WarmLink/
├── frontend/                 # React + Vite user interface, still localStorage-backed
│   └── src/services/api.js   # Frontend data boundary and fictional seed records
├── backend/
│   ├── lambda_function.py   # Self-contained Python 3.12 Lambda handler
│   ├── API.md               # Contract, schema, IAM, and manual setup guidance
│   └── test_events/         # Console event templates with placeholder demo keys
├── tests/test_backend.py    # unittest suite with an in-memory DynamoDB mock
├── .env.example             # Safe configuration placeholders
├── .gitignore
└── README.md
```

## Phase 1 demo data

The frontend uses fictional Lucknow donations, requests and deliveries stored in browser localStorage. Its reset control restores demo data in the browser only. The reserved Anonymous donor jackets now have a corresponding reserved request and active delivery record.

## Phase 2 backend

The Lambda supports `dashboard`, `get_donations`, `add_donation`, `get_requests`, `add_request`, `matches`, `reserve`, `get_deliveries`, `deliver`, and `seed_demo`. It uses the existing `WarmLink` DynamoDB table and requires `TABLE_NAME` and `DEMO_KEY`. Reservation and delivery completion use conditional DynamoDB transactions. See [backend/API.md](backend/API.md) for exact request/response formats and AWS console setup.

The frontend has not been connected to Lambda. Phase 3 will replace the localStorage calls in `frontend/src/services/api.js` with authenticated API calls and normalize ISO timestamps/statuses as needed. This repo contains no AWS credentials, and no real AWS requests have been made.

## AI tool disclosure

OpenAI Codex was used to assist with implementation, code review, and documentation. Project contributors should review and validate the work before deployment.
