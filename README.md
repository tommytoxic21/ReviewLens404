# ReviewLens404

## Stack

- Frontend: React + TypeScript (Vite)
- Backend: Node.js + TypeScript + Fastify
- Database: PostgreSQL
- Managed identity: Clerk
- Supported review platform: Google Maps
- Review provider: SerpApi Google Maps APIs

## Prerequisites

- Node.js (LTS)
- PostgreSQL

## Setup

1. Clone the repo.
2. Install dependencies:
   - `cd frontend && npm install`
   - `cd backend && npm install`
3. Copy `backend/.env.example` to `backend/.env` and fill in your values.
4. Copy `frontend/.env.example` to `frontend/.env.local` and fill in your values.
5. Create the PostgreSQL databases named in `DATABASE_URL` and
   `TEST_DATABASE_URL`.
6. Apply backend database migrations with `cd backend && npm run db:migrate`.

Required backend configuration:

- `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`: Clerk backend credentials.
- `DATABASE_URL`: the application PostgreSQL database.
- `TEST_DATABASE_URL`: a separate disposable PostgreSQL test database.
- `SERPAPI_API_KEY`: server-side SerpApi credential for Google Maps review
  ingestion.
- `PORT`: optional; defaults to `3001`.

Required frontend configuration:

- `VITE_CLERK_PUBLISHABLE_KEY`: Clerk's browser-safe publishable key.

The browser calls the same-origin `/api` path. Local development uses Vite's
proxy; production hosting should route `/api` to the backend.

Never put `CLERK_SECRET_KEY`, `SERPAPI_API_KEY`, or database credentials in a
frontend environment variable. Only variables prefixed with `VITE_` are
delivered to browser code.

## Run locally

- Backend: `cd backend && npm run dev` (http://localhost:3001/health)
- Frontend: `cd frontend && npm run dev` (http://localhost:5173)

## Sprint 1 workflow

1. Sign in through Clerk.
2. Create an AnalysisTarget with an entity name and public Google Maps place
   URL. The platform is fixed to Google Maps.
3. Open the persisted target workspace.
4. Choose **Ingest from source URL**. The backend loads the target using the
   verified Clerk identity and uses the target's saved URL—not a URL or owner ID
   supplied to the ingestion request.
5. ReviewLens resolves the Google Maps place through SerpApi, normalizes only
   records that contain both review text and rating, persists useful source
   metadata, and records the attempt as `succeeded` or `failed`.

ReviewLens does not provide a manual or file-import fallback in Sprint 1. It
does not create sample reviews when the provider fails or returns unusable
records.

Protected API routes are under `/api`:

- `GET /analysis-targets`
- `POST /analysis-targets`
- `GET /analysis-targets/:targetId`
- `GET /analysis-targets/:targetId/reviews`
- `DELETE /analysis-targets/:targetId`
- `POST /analysis-targets/:targetId/ingestions`

Each protected request verifies a Clerk session token. All target, review, and
ingestion-attempt access is constrained by the authenticated owner on the
backend.

### Browse the complete persisted review dataset (S3-015)

Open a saved analysis from **My Places**, then scroll to **Customer Reviews**.
The browser loads the complete persisted dataset independently of the saved
analysis's workspace preview. **Show more reviews** reveals eight additional
cards at a time until all reviews are visible. The existing rating selector
and sorting controls operate on the full loaded dataset; choose **All ratings**
to browse every review. S3-016 rating-range and date controls are not yet
implemented in the frontend; the backend contract is documented below.

Each card shows its rating and full text, plus source dates and reviewer names
when available. Missing source dates are omitted, and missing names are labeled
**Reviewer name unavailable**. Import timestamps are not shown as review dates.
Loading, empty, and retryable error states are separate. Changing the active
analysis or reloading its workspace after **Import reviews** reloads the dataset;
cancelled requests cannot replace the currently selected analysis's reviews.
Q&A history and its clearing controls remain independent of review browsing.

`GET /api/analysis-targets/:targetId/reviews` requires a verified Clerk session
and an AnalysisTarget owned by that user. For a saved analysis, use its
`analysisTargetId` as `targetId`.

The response is `{ reviews: [...], reviewCount: number }`. Each review uses the
existing workspace response fields:

- `id`: persisted review UUID (not the provider's review ID).
- `analysisTargetId`: owning target UUID.
- `rating`: persisted numeric rating.
- `reviewText`: complete persisted review text.
- `reviewedAt`: persisted source review date string, or `null`.
- `reviewerName`: persisted display name, or `null`.
- `sourceReviewId`, `reviewUrl`, `sourceMetadata`: persisted optional metadata,
  or `null`.
- `createdAt`: persistence timestamp serialized as an ISO date-time string.

Reviews are ordered by `createdAt` ascending, then `id` ascending to break
ties. Source dates are returned as stored; missing dates and names are not
replaced with persistence timestamps or placeholder names. An owned target
with no reviews returns `200` with `{ "reviews": [], "reviewCount": 0 }`.

Without filters, this endpoint returns all currently persisted reviews for the
target in one response, without the workspace's eight-review preview limit. It reads the
review table directly through the existing ownership-checked repository; it
does not fetch from the provider or restrict results to the latest ingestion
attempt. `reviewCount` comes from the returned dataset, not ingestion counts.
After S3-009 through S3-012 refreshes commit, a new request reflects the
persisted changes. Larger datasets may warrant pagination in a later change.

Errors follow the existing `{ "error": "message" }` convention: `401` for a
missing or invalid session, `400` for an invalid target UUID or filter, `404` for either
a nonexistent target or one owned by another user, and `500` for unexpected
failures.

### Filter the active review dataset (S3-016 backend)

The same authenticated endpoint accepts four optional query parameters:

| Parameter   | Accepted value                                              | Meaning                                                                |
| ----------- | ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| `minRating` | Decimal number from 1 to 5, inclusive                       | Rating greater than or equal to this value                             |
| `maxRating` | Decimal number from 1 to 5, inclusive                       | Rating less than or equal to this value                                |
| `startDate` | Real calendar date in `YYYY-MM-DD` format (years 0001–9999) | Source review date on or after this UTC day                            |
| `endDate`   | Real calendar date in `YYYY-MM-DD` format (years 0001–9999) | Source review date on or before this UTC day, including the entire day |

```http
GET /api/analysis-targets/:targetId/reviews?minRating=3&maxRating=5&startDate=2026-01-01&endDate=2026-01-31
```

All supplied filters combine with **AND** semantics. Any bound can be omitted;
equal bounds are valid. Fractional ratings are supported because persisted
ratings use a numeric 1–5 scale. Blank or repeated filter parameters, nonnumeric
ratings, ratings outside 1–5, exponent/hex notation, malformed or impossible
dates, timestamp query values, and inverted ranges return `400` with
`{ "error": "message" }`. Omit a parameter to clear it; omit all four to restore
the complete current dataset. Unrelated query parameters do not affect results
or ownership checks.

The response shape and ordering stay the same. `reviews` contains every matching
persisted review, and `reviewCount` equals its length, independent of ingestion
counts and preview limits. No matches returns `200` with
`{ "reviews": [], "reviewCount": 0 }`; this is not an ingestion failure. Filtering
reads only the selected owned AnalysisTarget's current review rows and does not
write reviews, targets, ingestion history, or Q&A history, or call the provider.
After a refresh commits, repeat the request to filter the updated dataset.

**Source-date handling:** `reviews.review_date` is nullable text. The current
ingestion path writes normalized ISO timestamps; the older ingestion path can
preserve raw source strings, including relative dates. Filtering recognizes
valid `YYYY-MM-DD` dates and ISO timestamps of the form
`YYYY-MM-DDTHH:mm:ss[.fraction](Z|±HH:mm)`, with surrounding whitespace ignored.
Timestamp offsets are converted to UTC before comparing calendar days. A date
without a time represents that UTC calendar day. Missing, blank, impossible,
relative (for example `2 weeks ago`), timezone-free timestamps, and other
nonstandard/ambiguous dates (such as `01/02/2026`) do not match **any active date
filter**, including a single start or end bound. They remain eligible for
rating-only and unfiltered requests. The backend does not guess dates, substitute
ingestion/persistence timestamps, or rewrite the stored value; `reviewedAt` is
still returned exactly as persisted.

Rating predicates are applied in the repository's target-scoped database query;
date predicates are applied to those ordered rows using strict source-date
parsing. This avoids unsafe SQL casts of legacy text without a schema migration.
Like S3-015, the endpoint loads the matching dataset in one response; server-side
pagination remains future work.

For the frontend portion of S3-016, use this response as the shared dataset for
both Review Preview and the complete review browser. Slice/incrementally reveal
only this filtered array and display its `reviewCount`. The workspace endpoint's
initial eight-review preview and aggregate summary remain unfiltered; do not
combine them with applied-filter results. The remaining UI work includes pending
versus applied selections, Apply/Cancel/Clear controls, visible active filters,
loading/error/no-match states, target switching and refresh request coordination,
and frontend tests. These filter parameters do not change Q&A context or history.

## Code quality and tests

Run these inside `frontend/` or `backend/`:

- Lint: `npm run lint`
- Format: `npm run format`, `npm run format:check`
- Tests: `npm test`

Frontend CI also requires 80% aggregate coverage for lines, functions,
branches, and statements, and 100% coverage of changed executable TypeScript
lines in `frontend/src`. Test files, `setupTests.ts`, mock files, and
non-TypeScript assets are excluded from the changed-code check; non-executable
lines do not count.
Run the frontend gate locally from `frontend/` after fetching the target branch:

```powershell
git fetch origin main
$env:BASE_SHA = git merge-base HEAD origin/main
npm run test:changed-coverage
```

Backend CI applies the same 80% aggregate thresholds and requires 100%
coverage of changed executable TypeScript lines in `backend/src`. Test files,
mock files, and non-TypeScript assets are excluded from the changed-code check.
Run the backend gate locally from `backend/` after fetching the target branch:

```powershell
git fetch origin main
$env:BASE_SHA = git merge-base HEAD origin/main
npm run test:changed-coverage
```

Backend database integration tests require `TEST_DATABASE_URL`. The test
database must be separate from the development database because the tests
delete their own AnalysisTarget records between cases. Provider tests use
deterministic mocks and never require a live SerpApi key.

Backend database commands:

- Generate a migration after changing the schema: `npm run db:generate`
- Apply committed migrations: `npm run db:migrate`

Tools: ESLint (lint), Prettier (formatting), Vitest (tests).
The frontend also uses React Testing Library and jsdom.
NOTE: TypeScript is pinned below 6.1 because typescript-eslint doesn’t support newer versions yet (this was a workaround - idk if it will cause issues for anyone [Daniel])

## Engineering standards

See engineering-standards.md for the project's conventions for contributors and AI coding assistants.

## Structure

- `frontend/`: React UI
- `backend/`: Fastify API
