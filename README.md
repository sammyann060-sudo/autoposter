# OmniPost

OmniPost is a social publishing app with a Supabase-backed data API, Redis/BullMQ scheduler, OAuth account linking, encrypted account tokens, and a browser dashboard.

## Run locally

Requirements: Node.js 20+, a Supabase project, Redis (Docker is included for local development), and provider developer apps for channels you want to connect.

1. Copy `.env.example` to `.env` and set `SUPABASE_URL`, the server-only `SUPABASE_SERVICE_ROLE_KEY`, `JWT_SECRET` (32+ random characters), and `TOKEN_ENCRYPTION_KEY` (64 hex characters). Set `APP_URL` to the URL you use in each provider's OAuth redirect allowlist; the callback path is `/api/oauth/callback`.
2. Start the local queue: `docker compose up -d redis`.
3. Install dependencies: `npm install`.
4. Generate the schema SQL with `node server/migrate.js > supabase_schema.sql`, then run that SQL in the Supabase Dashboard's SQL Editor.
5. Start the API and dashboard: `npm start`.
6. In another terminal, start the dispatcher and publishing worker: `npm run worker`.
7. Open `http://localhost:3000`, create an account, and link provider accounts from **Connections**.

Keep the API and worker running. The API checks Supabase at `/api/health`. The worker checks due posts every 15 seconds and refreshes supported expiring tokens hourly. Never expose `SUPABASE_SERVICE_ROLE_KEY` or any Supabase secret key in a `VITE_` variable or browser bundle.

## Deploy the web app and API to Vercel

The repository includes a root `index.js`, `vercel.json`, and a `public/` asset directory for Vercel's Express runtime and static CDN. Import the GitHub repository with the repository root as the Root Directory and `main` as the Production Branch. Vercel should detect the Express framework; do not set a custom output directory or run database migrations during the build.

Configure these Vercel Production environment variables before relying on the live app:

- `APP_URL`: the deployed HTTPS origin, for example `https://your-project.vercel.app`.
- `SUPABASE_URL`: your Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: a Supabase secret/service-role key. This is server-only; never use a `VITE_` prefix or expose it in the browser.
- `REDIS_URL`: a publicly reachable Redis URL; use `rediss://` when TLS is required.
- `JWT_SECRET`: at least 32 random characters.
- `TOKEN_ENCRYPTION_KEY`: 64 hexadecimal characters.
- `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_BASE_URL`, and optionally `S3_ENDPOINT` for uploads.
- Shared provider OAuth app credentials (client ID/key and client secret) only for channels you intend to enable. These are app credentials, not users' personal social tokens. Add each deployed callback URL, `https://your-project.vercel.app/api/oauth/callback`, to the provider app. Users can sign in without connecting a channel; linking requires the corresponding provider app credentials.

Apply the generated schema SQL once in the Supabase Dashboard's SQL Editor before using the app. `node server/migrate.js` prints the SQL; it does not connect to the database. Do not commit `.env` or place secrets in `vercel.json`.

### Run the publisher worker

Vercel hosts the request-serving Express app; it does not keep the BullMQ consumer in `server/worker.js` running as a permanent process. Deploy a separate always-on Node background worker (for example, on Render, Railway, or Fly.io) with this repository, `npm install`, and `npm run worker`. Give it the same `SUPABASE_URL`, server-only `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`, `TOKEN_ENCRYPTION_KEY`, and provider credentials used by the API. Without this separate worker, scheduled posts will not be dispatched or published.

## Implemented backend

- Versioned SQL migrations for users, linked accounts, articles, scheduled posts, and short-lived OAuth state.
- Email/password registration and login, signed bearer sessions, request validation, auth rate limits, and owner-scoped APIs.
- AES-256-GCM encryption for social access/refresh tokens.
- OAuth authorization code flows with state; PKCE for X. The callback obtains account identities and stores tokens server-side.
- Signed S3-compatible uploads for R2/S3, with URLs stored on articles for platform ingestion.
- Post CRUD and scheduling APIs, a due-job dispatcher, BullMQ retries, status/error tracking, retry/cancel actions, and a basic post-count analytics endpoint.
- Publisher adapters for text/image/video cases supported by each provider. Instagram, TikTok, and YouTube require public media URLs. TikTok requires a verified URL domain and approved Direct Post app. YouTube uploads default to private.

## Provider setup and real-world limits

Users create an OmniPost account and sign in before linking social accounts from **Connections**. Login and the dashboard work with no social accounts linked; scheduling and publishing require a connected account. Each user authorizes their own accounts through OAuth, and their access/refresh tokens are encrypted in PostgreSQL. Users never enter personal social tokens in environment variables. Configure the shared provider OAuth app client ID/secret only for platforms you enable, and register `APP_URL/api/oauth/callback` with each provider. Provider app review, granted scopes, account type, rate limits, quotas, and platform policies still apply. Configure S3/R2 values and a public HTTPS media base URL before uploading media. Set the bucket CORS policy to allow browser `PUT` requests from `APP_URL` with the `Content-Type` header.

The adapters intentionally reject unsupported combinations, such as X media uploads and TikTok photo posts. TikTok audience settings are checked against creator account options at publish time. Platform analytics and evergreen recurrence are not implemented. OAuth refresh is implemented for X, Google/YouTube, and TikTok; Meta page-token renewal depends on the token type and must be handled according to the Meta app's setup. Provider API versions and review requirements can change; configure `META_GRAPH_VERSION` as needed.

The UI displays OmniPost post counts, not platform impression/follower analytics. A queued post only becomes published after a provider returns success; failed posts remain visible with an error and can be retried from the API. Never expose `.env` or database credentials publicly.
