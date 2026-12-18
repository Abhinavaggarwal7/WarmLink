# Cognito and API Gateway setup

## User pool

Create an email-verified user pool with donor self-registration and a managed login domain. Use a public SPA client without a client secret. Allow the authorization code grant with `openid`, `email` and `profile`. WarmLink uses PKCE with S256.

Register the exact callback and logout URLs below. For local testing use `http://127.0.0.1:5173/auth/callback` and `http://127.0.0.1:5173/`. Create administrator-managed groups named `NGO` and `COORDINATOR`.

## HTTP API and Lambda

1. Connect `POST /api` to the Python Lambda with HTTP API payload format 2.0.
2. Attach a JWT authorizer using `$request.header.Authorization`, the user pool issuer and the public client ID as audience.
3. Allow CORS for the exact frontend origin, method `POST` and headers `Authorization` and `Content-Type`. Let API Gateway handle preflight.
4. Restrict Lambda invocation to the intended API, stage and route. Prevent untrusted direct invocation and public function URLs. Lambda relies on API Gateway to validate JWT signatures.
5. Deploy the handler with these environment variables. Replace the placeholders with values from your deployment.

```dotenv
AUTH_MODE=cognito
TABLE_NAME=<table-name>
COGNITO_ISSUER=https://cognito-idp.<region>.amazonaws.com/<user-pool-id>
COGNITO_APP_CLIENT_ID=<public-client-id>
BEDROCK_ENABLED=false
```

See [the API guide](../backend/API.md) for DynamoDB permissions and optional Bedrock configuration. Keep demo authentication restricted to isolated development environments.

## Frontend

Set these public build variables in an ignored environment file. Keep secrets out of all `VITE_` variables.

```dotenv
VITE_AUTH_MODE=cognito
VITE_COGNITO_DOMAIN=https://<domain-prefix>.auth.<region>.amazoncognito.com
VITE_COGNITO_CLIENT_ID=<public-client-id>
VITE_COGNITO_ISSUER=https://cognito-idp.<region>.amazonaws.com/<user-pool-id>
VITE_COGNITO_REDIRECT_URI=https://<frontend-domain>/auth/callback
VITE_COGNITO_LOGOUT_URI=https://<frontend-domain>/
VITE_API_BASE_URL=https://<api-id>.execute-api.<region>.amazonaws.com
```

Append the stage name to the API base URL for a named stage. Omit the trailing slash and `/api`. Build with `npm run build` in `frontend/` and configure the host to serve `index.html` for `/auth/callback`.

## Verify access

- Register a donor and check that another donor cannot see their records.
- Assign separate test users to each privileged group. Sign in again after group changes. Verify NGO users can manage their requests and only coordinators can reserve matches and confirm deliveries.
- Check that missing tokens, ID tokens and demo keys alone receive HTTP 401. Forbidden actions should return HTTP 403.
- For authentication failures, check the sanitized `warmlink_auth_rejected` log entry. Keep tokens, user identifiers and authorization headers out of logs.
