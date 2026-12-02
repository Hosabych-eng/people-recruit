# PeopleForce → PeopleRecruit migration

Autonomous one-off import of vacancies/jobs and candidates (with CV files) from PeopleForce API v3 into this app’s Prisma DB + Supabase Storage.

**Do not run against production until you intentionally set real credentials and remove `--dry-run`.**

## Prerequisites

1. Env vars (prefer CLI / local `.env` — **never commit a real API key**):
   - `PEOPLEFORCE_API_KEY` — PeopleForce public API key (`X-API-KEY`)
   - `DATABASE_URL` / `DIRECT_URL` — target Postgres (**required only without `--dry-run`**)
   - `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` — for CV upload (falls back to local `storage/uploads` if unset)
   - Optional: `SUPABASE_BUCKET_CANDIDATE_DOCS` (default `candidate-documents`)
   - Optional: `PEOPLEFORCE_API_BASE` (default `https://app.peopleforce.io/api/public/v3`)

2. Dependencies installed (`npm install`) and Prisma client generated.

## Commands

Dry run (API only — no DB / upload writes), first 5 candidates:

```bash
PEOPLEFORCE_API_KEY="…" npx tsx scripts/migrate-peopleforce.ts --dry-run --limit=5
```

Or with a local `.env` file:

```bash
npx tsx --env-file=.env scripts/migrate-peopleforce.ts --dry-run --limit=10
```

Full migration:

```bash
npx tsx --env-file=.env scripts/migrate-peopleforce.ts
```

## Behaviour

- All PeopleForce requests send `Accept: application/json` and `User-Agent: Mozilla/5.0`.
- List `GET /recruitment/candidates?page=N` exposes **`resume: true`** only (boolean). The real **`resume_url`** comes from `GET /recruitment/candidates/{id}` after a **250ms** delay when the flag is set.
- Uses nested `applications[]` for `vacancy.title` and `pipeline_state.name`.
- Cleans `<br>` tags in `cover_letter`; filters non-http `urls`; stores LinkedIn separately as a `CandidateLink`.
- Upserts by **email** (case-insensitive), else by **name** — re-runs do not create duplicates.
- On real runs: downloads the CV, uploads to the candidate-documents bucket, writes `CandidateDocument` + durable `resumeLink`.
- Progress is logged to stdout; failures append to **`migration-errors.json`** in the repo root (gitignored).

## Safety

- Missing `PEOPLEFORCE_API_KEY` → script exits immediately (no API / DB writes).
- `--dry-run` skips Prisma and Supabase writes entirely (no `DATABASE_URL` needed).
- Prefer `--dry-run --limit=5` first, then a staging DB for a real import.
