# OmniPost

OmniPost is a self-hosted social publishing app with a PostgreSQL-backed API, Redis/BullMQ scheduler, OAuth account linking, encrypted account tokens, and a browser dashboard.

## Run locally

Requirements: Node.js 20+, Docker Desktop, and provider developer apps for the channels you want to connect.

1. Copy `.env.example` to `.env` and set `JWT_SECRET` (32+ random characters) and `TOKEN_ENCRYPTION_KEY` (64 hex characters). Set `APP_URL` to the URL you use in each provider's OAuth redirect allowlist; the callback path is `/api/oauth/callback`.
2. Start the database and queue: `docker compose up -d`.
3. Install dependencies: `npm install`.
4. Apply migrations: `npm run migrate`.
5. Start the API and dashboard: `npm start`.
6. In another terminal, start the dispatcher and publishing worker: `npm run worker`.
7. Open `http://localhost:3000`, create an account, and link provider accounts from **Connections**.

Keep the API and worker running. The API checks PostgreSQL at `/api/health`. The worker checks due posts every 15 seconds and refreshes supported expiring tokens hourly. For production, use managed PostgreSQL/Redis, HTTPS, strong secrets, private storage credentials, backups, and a process supervisor.

## Deploy the web app and API to Vercel

The repository includes a root `index.js`, `vercel.json`, and a `public/` asset directory for Vercel's Express runtime and static CDN. Import the GitHub repository with the repository root as the Root Directory and `main` as the Production Branch. Vercel should detect the Express framework; do not set a custom output directory or run database migrations during the build.

Configure these Vercel Production environment variables before relying on the live app:

- `APP_URL`: the deployed HTTPS origin, for example `https://your-project.vercel.app`.
- `SUPABASE_DB_URL` (or `DATABASE_URL`): the PostgreSQL connection URI. For Supabase, copy the Transaction pooler URI from the project's **Connect** dialog and replace its password placeholder. Set `PGSSL=true`. The app uses Supabase Postgres directly; `SUPABASE_URL` and publishable/secret API keys do not replace this database URI and are not used by the current backend.
- `REDIS_URL`: a publicly reachable Redis URL; use `rediss://` when TLS is required.
- `JWT_SECRET`: at least 32 random characters.
- `TOKEN_ENCRYPTION_KEY`: 64 hexadecimal characters.
- `PGPOOL_MAX`: keep low for serverless instances (default `3`).
- `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_BASE_URL`, and optionally `S3_ENDPOINT` for uploads.
- Shared provider OAuth app credentials (client ID/key and client secret) only for channels you intend to enable. These are app credentials, not users' personal social tokens. Add each deployed callback URL, `https://your-project.vercel.app/api/oauth/callback`, to the provider app. Users can sign in without connecting a channel; linking requires the corresponding provider app credentials.

Apply migrations once to the production database from a trusted machine or deployment job: set its production `SUPABASE_DB_URL` or `DATABASE_URL` and run `npm run migrate`. Do not commit `.env` or place secrets in `vercel.json`.

### Run the publisher worker

Vercel hosts the request-serving Express app; it does not keep the BullMQ consumer in `server/worker.js` running as a permanent process. Deploy a separate always-on Node background worker (for example, on Render, Railway, or Fly.io) with this repository, `npm install`, and `npm run worker`. Give it the same `DATABASE_URL`, `REDIS_URL`, `TOKEN_ENCRYPTION_KEY`, and the provider credentials used by the API. Keep the worker and Vercel app pointed at the same PostgreSQL and Redis instances. Without this separate worker, the website and API can deploy, but scheduled posts will not be dispatched or published.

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
