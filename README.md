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
cards at a time until all reviews are visible. Sorting operates on the full
loaded dataset. S3-016 adds rating-range and date filters, with a shared matching
dataset for the initial eight-card preview and the complete review browser.
Use **Clear Filters** to return to all saved reviews.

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

### Filter the active review dataset (S3-016)

In **Customer Reviews**, enter any combination of **Minimum rating**, **Maximum
rating**, **Start date**, and **End date**. The range controls replace the former
single-rating selector; use equal minimum and maximum ratings to select one
rating. Ratings may include decimals, and blank fields mean no bound.

- Editing fields creates pending selections and does not change results or make
  a request. **Unapplied changes** identifies pending edits.
- **Apply** validates the selections, activates them, and loads matching reviews.
  Invalid ratings, invalid dates, and reversed ranges cannot be submitted.
- **Cancel** restores the applied selections without making a request or changing
  results. **Clear Filters** clears both pending and applied selections and
  requests the complete current dataset.
- The active-filter summary describes the applied bounds, and the review badge
  displays the matching count. No matches has a dedicated message, separate from
  an empty imported dataset, loading, and errors.
- The initial eight-card preview and **Show more reviews** use the same filtered
  response. Sorting applies to all matches; applying, clearing, refreshing, or
  changing sort resets incremental display to eight cards. Sorting is retained
  when filters change.
- **Retry loading reviews** retries the applied bounds even if pending fields
  have changed. A new request cancels the previous request, and late successes or
  errors cannot replace current results.
- Switching analyses resets filters. Refreshing the current analysis after an
  import preserves applied filters and retrieves the updated matching dataset.
  Filters are local to the open dashboard and reset on a full page reload.

The dashboard's imported-review totals and average rating still describe the
whole persisted dataset. Review filters affect review browsing only, leaving
AI Q&A, Q&A history, ingestion history, and existing exports unchanged.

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

`ReviewBrowser` owns the applied filters and the current request. It supplies
the endpoint response to `ReviewsList`, which sorts and incrementally reveals
that one dataset. The workspace endpoint's initial preview is not used as a
fallback for filtered results. `targetsApi.listReviews` accepts optional filters
as its fourth argument, preserving the existing token, target ID, and abort
signal arguments.

#### S3-016 verification and manual checks

The backend review-route integration suite covers all nine issue scenarios:
minimum rating, maximum rating, combined ratings, inclusive dates, combined
rating/date filters, clearing, zero results, target scoping, and cross-user
denial. It also checks validation, source dates, ordering, fresh persisted data,
and non-mutation of reviews, targets, ingestion attempts, and Q&A history.
Frontend API, validation, browser, list, and App tests cover pending edits,
Apply/Cancel/Clear, parameter serialization, matching counts, no-match messages,
validation, sorting, incremental display, cancellation, retry, late responses,
analysis switching, and filter preservation after successful or failed imports.

To check the UI manually, run the backend and frontend development servers,
sign in, and open an analysis with persisted reviews (ideally more than eight,
with varied ratings and source dates):

1. Edit all four fields. Confirm cards/counts remain unchanged until **Apply**.
   Apply a known range and confirm the active summary, count, and visible cards.
2. Change the fields again and choose **Cancel**. Confirm the previously applied
   selections and results remain. Choose **Clear Filters** and confirm the full
   current dataset returns.
3. Try minimum rating `6`, minimum `5` / maximum `2`, and a start date after the
   end date. Confirm validation blocks the request and preserves current cards.
4. Apply equal date bounds containing a known review. Check both boundaries and
   confirm reviews without usable source dates are excluded. Try a range with
   no matches and confirm it does not show an ingestion failure.
5. Apply a range with more than eight matches. Check sorting and **Show more
   reviews** against the matching count, then change filters and confirm the
   display resets to eight cards.
6. With network throttling, apply two different filters quickly, or clear while
   loading. Confirm only the newest results appear. Simulate a failed review
   request and retry; pending edits must not alter the retried bounds.
7. Switch analyses during loading. Confirm old cards never appear in the new
   analysis and fields reset. Import reviews in the current analysis and confirm
   applied filters remain while matching results refresh.
8. Confirm Q&A/history and existing exports still use their existing behavior,
   including when review filters have no matches.

## Supporting evidence (S3-013)

Grounded answers show **Supporting Evidence** beneath the response, both
immediately after asking and when reopening saved Q&A history. Cards display the
server-selected persisted excerpts, exact numeric ratings alongside stars, and
available reviewer names, source dates, and HTTPS original-review links.
**Review details** expands to show the persisted Review ID and available source
review ID for verification. Missing names are explicitly marked unavailable;
missing dates and links are omitted. The frontend never reconstructs evidence
from the review browser, filters, or generated answer text.

The API client retains the complete question response, so evidence remains
visible even if refreshing history fails. Legacy answers without evidence, old
context-wide evidence without target identity, and `insufficient_evidence`
responses have no Supporting Evidence section. Existing exports and legacy
history remain unchanged. Representative support is not an exhaustive set of
matching reviews; the larger selected set is available through S3-014 below.

A model response claiming to answer without any verifiable citations remains a
`502` provider-response error: no unsupported answer is displayed or saved, and
the user can retry the retained question. A valid model explanation that the
dataset cannot answer the question remains `insufficient_evidence`, is displayed
normally, and is saved in history. The full S3-BR-020 through S3-BR-022 definitions
are not included in the repository; implementation follows the issue's supplied
outcome and technical guidance.

Manual verification (start backend and frontend with `npm run dev` in each):

1. Sign in, open an owned analysis with persisted reviews, and ask a supported
   question. Check that the answer and representative excerpts appear together.
   Expect two to five when appropriate, or one when only one supports the answer.
2. Compare quotation text and the **Review details** ID with the persisted Review
   record. Check ratings, source dates, names, and any original-review link.
   Verify a review lacking metadata shows no invented name or date.
3. Ask another question, reload, and reopen the saved analysis. Evidence should
   remain attached to its answer without duplicating the latest response. Switch
   between analyses and confirm no evidence from the previous analysis appears.
4. Check an insufficient-evidence response and an older history entry without
   selected evidence: neither should display an empty or misleading section.
   Simulate a `502` question response and confirm the error appears, the question
   stays editable, and existing history remains intact. Retry the question.
5. At desktop and narrow/mobile widths, verify cards wrap and read comfortably.
   Use the keyboard to focus and toggle **Review details**, and follow a source
   link. Verify review filtering, sorting, pagination, history clearing, and CSV /
   Markdown exports still work independently of supporting evidence.

Automated provider tests use mocks. A live OpenAI walkthrough is still needed to
assess the semantic relevance of the model's selected reviews.

## View supporting reviews (S3-014)

A grounded answer with additional selected support offers **View Supporting
Reviews (N)** beneath its representative evidence. Activate it again to collapse.
The list includes the representative reviews and any additional reviews explicitly
selected by the model in the same Q&A call. It preserves their full saved text,
ratings, available names/dates, original-review links, and persisted IDs. The
existing **Customer Reviews** browser remains the complete current dataset with
its independent filtering, sorting, and pagination.

The model considers at most 80 reviews, subject to existing text budgets. Being
included in its prompt does not make a review relevant. The backend validates
and deduplicates every selected ID against both that context and the current
owned dataset. Up to five excerpts remain visible as representative evidence;
`supportingReviews` holds the full selected set in the same persisted JSONB
response. Legacy history and insufficient-evidence answers show no larger-list
control. No new model call, database migration, or search infrastructure is used.

Supporting reviews are explicitly labeled **saved versions from answer time**.
When history loads, removed review IDs are marked unavailable and updated text
or metadata is marked changed. The original snapshot remains inspectable and
is never passed off as a current dataset record. Re-ingestion refreshes the
history check; availability is not continuously polled. The full definitions of
S3-BR-020 through S3-BR-024 are not present in project documentation, so this
implementation follows the supplied issue outcome and technical guidance.

Manual verification:

1. Start both packages with `npm run dev`, sign in, and open an owned analysis
   with more than five reviews relevant to a question and some unrelated reviews.
   Ask the question. Check the representative excerpts and expand **View
   Supporting Reviews**. Confirm the larger list contains only explicitly
   selected reviews; compare IDs, full text, and metadata with persisted records.
2. Collapse and expand with mouse and keyboard (Tab, Enter/Space). Check the
   scrollable list at desktop and mobile widths, including long text and IDs.
   Verify missing metadata is not invented and original-review links are safe.
3. Reload/reopen the saved analysis and confirm the selection persists. Switch
   targets during a delayed question/history response; no earlier target's
   supporting reviews should appear in the new workspace.
4. Re-ingest an updated selected review and confirm its saved version is labeled
   changed. In a disposable test database, remove a selected Review and reload
   history: its snapshot must be labeled unavailable. New unrelated reviews must
   not join an old answer's selection. Historical text must remain unchanged.
5. Check a question with only a small supporting set, a refusal, and legacy
   history: no empty or redundant larger-list control should appear. Verify
   representative evidence, history clearing, saved analyses, complete review
   browsing/filtering, and CSV/Markdown exports still work.

Provider tests are mocked; verify semantic relevance with a live OpenAI request
as part of acceptance. A larger set is shown only when the model identifies one
within the bounded context, not whenever the complete dataset has many reviews.

## Reusable analysis templates (S3-021, #119)

Sign in and select **Analysis Templates** in the primary navigation beside
**My Places**, or open `/analysis-templates` directly. No saved place or active
analysis is required. Templates are retrieved from the backend on each visit
and reload; they are not stored in local storage.

- **Create template** opens a named question editor. Enter a name and one to
  five questions, then select **Save template**.
- The library displays each template's complete questions in saved order.
  **Edit** retrieves its current backend record and lets you rename it, edit
  questions, **Add question**, **Remove**, or **Move up / Move down** before saving.
- The editor prevents blank values, enforces the backend length limits, and
  disables removal of the final question and addition beyond five questions.
  **Cancel** leaves the saved template unchanged. Failed saves retain the draft
  so it can be corrected or retried.
- **Delete** asks for confirmation before deleting the selected template.
  Loading, empty, retryable list errors, operation errors, and successful saves
  or deletions have separate visible states. Actions are disabled during writes.
- Navigation and browser Back/Forward support the template page. Signing out
  hides the library; switching Clerk accounts clears the prior account's view.

`frontend/src/analysisTemplatesApi.ts` exports typed list/get/create/update/remove
methods using the existing authenticated request helper, now shared through
`apiClient.ts`. `AnalysisTemplates` owns the library's API interactions;
`AnalysisTemplateForm` accepts initial values and save/cancel callbacks without
depending on Clerk, a target, or the API. S3-022 can reuse these types and API
methods for template selection in an analysis workspace.

### Manual acceptance checks

1. Apply the existing backend migrations, then start `npm run dev` in both
   `backend/` and `frontend/` with the usual Clerk/database environment settings.
2. Sign in, open **Analysis Templates**, create a template with two questions,
   and reload. Verify the name and question order are restored.
3. Edit the template: rename it, change text, add a question, move questions up
   and down, and remove one. Save, reload, and verify the result. Try **Cancel**
   on another edit and verify the saved values remain unchanged.
4. Try a whitespace-only name or question. Verify saving is rejected. Add five
   questions and verify **Add question** is disabled; reduce to one and verify
   its **Remove** button is disabled.
5. Select **Delete**, cancel the confirmation, and verify the template remains.
   Confirm deletion, reload, and verify it is absent.
6. Stop the backend to test loading failures and retry. Interrupt a save to
   verify the draft and error remain visible. Restart the backend and retry.
7. Sign in with another account and verify the first account's templates are
   absent. Return to **My Places** and check review filters, Q&A, saved-analysis
   management, and CSV/Markdown export still work.

Only saved edits persist; unsaved drafts are discarded when leaving the page.
Concurrent edits use the backend's last-write-wins behavior. Template execution
and saving historical results are available in the analysis workspace (S3-022
and S3-023, below).

### Authenticated API

Templates belong to the authenticated Clerk user and are independent of saved
analyses and AnalysisTargets. All endpoints require a valid Clerk session:

| Method | Path | Body | Success |
| --- | --- | --- | --- |
| `POST` | `/api/analysis-templates` | `name` and `questions` | `201 { "template": ... }` |
| `GET` | `/api/analysis-templates` | None | `200 { "templates": [...] }` |
| `GET` | `/api/analysis-templates/:templateId` | None | `200 { "template": ... }` |
| `PATCH` | `/api/analysis-templates/:templateId` | `name`, `questions`, or both | `200 { "template": ... }` |
| `DELETE` | `/api/analysis-templates/:templateId` | None | `204`, empty body |

Example create body:

```json
{
  "name": "Service and value",
  "questions": [
    "What do reviewers say about service?",
    "Do reviewers consider this good value?"
  ]
}
```

Each returned template contains `id` (UUID), `name`, `questions` (ordered string
array), `createdAt`, and `updatedAt` (ISO date-time strings). Owner IDs are not
exposed in responses. Lists contain only the caller's templates, newest first
by creation time, then UUID ascending for ties. An empty list is
`{ "templates": [] }`.

- Names must contain 1–200 characters after trimming, consistent with saved
  analysis names. Each question must contain 1–500 characters after trimming,
  consistent with existing review Q&A. API length checks use JavaScript string
  length (UTF-16 code units).
- Templates require 1–5 questions. Blank or whitespace-only strings, nulls,
  incorrect types, and embedded null characters are rejected. Surrounding
  whitespace is removed without changing question order. Duplicate names and
  duplicate questions are permitted.
- Create requires both fields. PATCH requires at least one field and leaves
  omitted fields unchanged. A supplied `questions` array replaces the entire
  collection atomically in its supplied order; use it to add, edit, remove, or
  reorder questions. Concurrent edits to the same field use last-write-wins.
- Unknown body fields, including `ownerId`, `userId`, `id`, timestamps, and
  `analysisTargetId`, are rejected. Ownership always comes from Clerk, and every
  read, update, and delete is filtered by that owner in SQL.

Errors use `{ "error": "message" }`: `400` for invalid input or a malformed
template UUID, `401` for a missing/invalid session, `404` with
`Analysis template was not found.` for either a missing template or one owned
by another user, and `500` with a generic message for unexpected failures.
Invalid edits do not change existing data. Deleting an already deleted
template also returns `404`.

### Persistence and migration

`backend/src/db/schema.ts` defines `analysis_templates`:

| Column | PostgreSQL type | Behavior |
| --- | --- | --- |
| `id` | `uuid` | Primary key, generated by PostgreSQL |
| `owner_id` | `text` | Required Clerk user ID; indexed |
| `name` | `text` | Required nonblank name, at most 200 characters |
| `questions` | `text[]` | Required one-dimensional, one-based array of 1–5 nonnull, nonblank questions, each at most 500 characters |
| `created_at` | `timestamptz` | Required, defaults to `now()`; unchanged by edits |
| `updated_at` | `timestamptz` | Required, defaults to `now()`; repository refreshes it on edits |

Database CHECK constraints enforce name length/nonblank content, array shape
and cardinality, and each question's nullability, length, and nonblank content.
A single row keeps question ordering explicit and replacement atomic without
question joins or position maintenance. There is no target foreign key;
deleting an analysis target does not delete templates.

Generated migration `backend/drizzle/0007_analysis_templates.sql`, its snapshot,
and the appended journal entry add only the new table and owner index. Earlier
migrations and existing tables are preserved. Apply with `cd backend && npm run
db:migrate` against the intended database; use a separate `TEST_DATABASE_URL`
for tests.

S3-022 loads an owned template through `requireAnalysisTemplateForOwner` and
executes its questions in order against an independently authorized target.
S3-023 stores independent execution snapshots so template edits or deletion
cannot rewrite historical results. Template CRUD and saved-result operations
make no OpenAI or review-provider requests; only explicit template execution
invokes the existing Q&A model.

Automated tests in `backend/src/analysisTemplates/` exercise CRUD through the
production app/error handler with mocked Clerk identity and real PostgreSQL,
fresh-connection persistence, question edits/order, boundaries and invalid
payloads, cross-user isolation, target independence, and direct database
constraint failures. `backend/src/db/schema.test.ts` also checks the schema.
Frontend tests cover authenticated API contracts, CRUD interactions, reloads,
question ordering and validation, confirmation/cancellation, API failures,
expired sessions, stale requests, account changes, and application navigation.

## Execute an analysis template (S3-022)

Open a saved analysis or target workspace and find **Run an Analysis Template**,
separate from ordinary Q&A. Select a saved template to preview its ordered
questions, then choose **Run Template**. The control is disabled until reviews
are available and while the workspace is loading/importing or a run is underway.
The server also requires ownership and at least one successful ingestion for
that target. An earlier successful dataset remains usable after a failed refresh.

The panel shows loading and empty-library states, retryable API errors, and an
execution indicator. Results appear together when the run finishes, in original
question order. Each question shows an answer, an insufficient-evidence response,
or an individual failure. Successful answers remain visible when other questions
fail. Representative evidence and larger supporting-review sets use the existing
`SupportingEvidence` and `ReviewCard` components. Choose **Save result** to add
a run to **Saved Template Results** (S3-023). Template results remain separate
from ordinary Q&A history and its exports.

### Execution API contract

`POST /api/analysis-targets/:targetId/template-executions` requires a Clerk
session and JSON `{ "templateId": "<saved-template-uuid>" }`. For a saved
analysis, use its `analysisTargetId`, not its saved-analysis UUID. No owner IDs,
questions, reviews, or review-browser filters are accepted. The endpoint loads
the owned template and owned target's persisted reviews before invoking AI.

A processed run returns `200 { "execution": ... }`, including partially or
entirely failed runs. `execution` contains:

| Field | Meaning |
| --- | --- |
| `id` | Server-generated UUID identifying the execution and its persisted snapshot |
| `template` | Snapshot of `id`, `name`, ordered `questions`, and `updatedAt` |
| `analysisTargetId` | Authorized dataset's target UUID |
| `dataset` | `totalReviews` and `reviewsUsed` for the bounded context at run start |
| `startedAt`, `completedAt` | ISO timestamps |
| `status` | `completed`, `partial_failure`, or `failed` |
| `results` | Ordered question results with one-based `position` and original `question` |

Each successful question result contains `status: "answered"` or
`"insufficient_evidence"` and `response`, using the existing Q&A response fields:
`status`, `answer`, `reviewsUsed`, `totalReviews`, `evidence`, and
`supportingReviews`. Insufficient evidence (including scope refusals) is a valid
response, not an execution failure. Failed questions contain `status: "failed"`
and `error: { "code": "QUESTION_FAILED", "message": "..." }` instead of a
response. Their safe error message does not expose provider or database details.
The server stores this snapshot before returning it. S3-023 saves and reopens
the same contract without accepting client-generated answers.

Preflight failures use `{ "error": "message" }`: `400` for malformed IDs or
bodies/extra fields; `401` for an absent/invalid session; `404` for missing or
other-user templates/targets; `409` for no usable successfully ingested reviews;
`503` for unconfigured Q&A; and the existing generic `500` for unexpected setup
failures. All preflight checks complete before any model call.

### Grounding, execution strategy, and limits

`templateExecutionService.ts` executes the 1–5 saved questions sequentially with
one call to the existing Q&A model per question, continuing after individual
failures. It calls the shared `answerQuestionWithContext` path extracted from
`qaService.ts`. Ordinary `answerQuestionForTarget` still saves ordinary Q&A
history; template execution does not call that persistence wrapper.

Each run captures one server-built `buildReviewContext` snapshot: the existing
limits remain 80 recent persisted reviews, 1,500 characters per review, and
30,000 review characters total. Thus execution uses the active persisted dataset
with the same bounded context as ordinary Q&A, not an exhaustive analysis of
every review. Review-browser filters do not affect it. The existing OpenAI
instructions, scope guards, insufficient-evidence handling, selected review-ID
validation, representative excerpts (up to five), and larger supporting sets
are reused. Evidence is rechecked against current persistence after each model
call, so fabricated, out-of-context, deleted, or changed excerpts cannot become
supporting evidence. Concurrent edits to templates or additional reviews do not
change the run's original questions/context.

Execution does not import or modify reviews, templates, saved analyses, ingestion
attempts, or Q&A history. S3-023 adds a server-owned execution record; apply its
migration before running templates. No additional dependency is needed.
There are no background jobs, automatic retries, or streaming per-question progress.
The existing provider timeout is 30 seconds per question; a five-question run may
take roughly 150 seconds plus database/network overhead. Deployment proxies must
allow a request of that duration. Re-running executes all questions again and can
incur additional model usage. Navigation aborts the browser request and discards
late responses; it does not guarantee cancellation of server-side AI work.
Results are cleared on target/analysis changes, template selection changes,
navigation away, or page reload. Explicitly saved results can be reopened from
**Saved Template Results** afterward.

### Manual verification

1. Configure the existing backend OpenAI key/model, start both development servers,
   sign in, and create a template with several questions in **Analysis Templates**.
2. Open an owned saved analysis with successfully ingested reviews. Select the
   template, confirm the preview order, and run it. Verify pending controls are
   disabled and each answer appears in order with supporting evidence where available.
3. Expand **View Supporting Reviews** when the model selects more than five reviews.
   Try an unsupported question and verify the insufficient-evidence explanation.
4. Confirm ordinary Q&A history and review counts remain unchanged. Switch targets
   during a run and verify the old run never appears in the new workspace.
5. Test an empty dataset/library, expired session, and unavailable API. Recover and
   retry. For deterministic partial-provider failures use the automated tests; a live
   provider failure is not required to verify acceptance.

The backend integration suite uses real disposable PostgreSQL data and mocked AI
calls to check ordered execution, selected datasets, partial failures, evidence,
scope-instruction reuse, ownership, preflight errors, snapshot behavior, and
unchanged persisted data. Frontend tests cover API serialization, previews,
pending/duplicate submission behavior, result/evidence display, errors/retries,
and stale responses during target switches. Live model semantic behavior is not
established by mocked tests.

## Save and reopen template results (S3-023)

In an analysis workspace, run a template and choose **Save result** below its
answers. Completed, partially completed, and entirely failed runs can all be
saved. The button disables during saving and after success; failures preserve
the generated answers for retry. **Saved Template Results** lists that analysis's
saved runs newest execution first, showing the original template name, execution
date, and completion status. Choose **Open result** to reopen or **Delete result**
to delete after confirmation. This section works even after every template has
been deleted or the analysis no longer has reviews.

New results, results saved in the current session, and reopened historical results
are explicitly labeled. Both views reuse `TemplateExecutionResults`,
`SupportingEvidence`, and `ReviewCard`. Changing analyses cancels pending browser
requests and resets views; late responses cannot appear under another analysis.
Loading, empty, retryable failure, and success states are provided. No browser
storage is used. Saved results are fetched from PostgreSQL after reload.

### Saved-result API contract

All routes require a valid Clerk session. The common prefix below is
`/api/analysis-targets/:targetId/template-runs`; use the analysis target UUID,
not the saved-analysis UUID.

| Method / suffix | Request | Response |
| --- | --- | --- |
| `POST /` | `{ "executionId": "<server-generated-run-uuid>" }` only | `200 { "run": { "execution": <TemplateExecution>, "savedAt": "<ISO timestamp>" } }` |
| `GET /` | No body | `200 { "runs": [{ "id", "templateName", "status", "completedAt", "savedAt" }] }` |
| `GET /:runId` | No body | `200 { "run": { "execution": <TemplateExecution>, "savedAt": "<ISO timestamp>" } }` |
| `DELETE /:runId` | No body | `204`, empty body |

`TemplateExecution` is the complete S3-022 contract described above. Timestamps
are ISO strings. The summary list excludes unsaved executions. POST is atomic
and idempotent: repeated or simultaneous saves return the same record and original
`savedAt`. Deleting a run removes it permanently; submitting its old ID cannot
recreate it. GET retrieves saved runs only. No endpoint accepts client-provided
answers, evidence, questions, owner IDs, or execution metadata. Saving and reopening
never call the AI model, including when the backend has no AI configuration.

Errors use the existing `{ "error": "message" }` envelope: `400` for malformed
UUIDs or invalid save payloads (including extra fields), `401` for missing/invalid
sessions, `404` for nonexistent, unsaved-on-read/delete, wrong-target, or
other-user resources, and a generic `500` for unexpected storage failures.
Every operation verifies the analysis owner; individual operations also require
the run owner and matching target. Save/delete include the target ownership
predicate in the mutation itself. A guessed run ID never grants access.

### Persistence, provenance, and historical evidence

Generated migration `backend/drizzle/0008_template_runs.sql`, its Drizzle snapshot,
and the appended journal entry add only `template_runs`:

| Column | Type / behavior |
| --- | --- |
| `id` | UUID primary key, generated by the execution service |
| `owner_id` | Required authenticated Clerk user ID |
| `analysis_target_id` | Required target UUID; foreign key with `ON DELETE CASCADE` |
| `execution` | Required JSONB containing the complete server-generated execution snapshot |
| `completed_at` | Required execution timestamp, used for ordering |
| `saved_at` | Nullable timestamp; null until the user explicitly saves |

The owner/target/completion index supports scoped listing. A CHECK constraint
requires an object with matching run/target IDs and a valid execution status.
The JSONB snapshot preserves template name/UUID/version timestamp, original
ordered questions, generated answers, representative excerpts, full supporting
reviews and their metadata, per-question statuses/errors, context counts, and
start/completion timestamps. There is no template foreign key: rename, question
edits, and template deletion cannot affect an existing snapshot.

The execution endpoint stages a server-generated snapshot before returning its
ID. Saving only marks that row as saved, so client answers are never trusted and
there is no second AI request. If staging fails, execution returns the generic
storage error rather than a result that cannot be saved. Saving a staged run is
safe to retry after a lost response. Browser cancellation does not guarantee
server-side cancellation of a run or a save; reloading saved history reconciles
an uncertain save outcome.

Reads reuse ordinary Q&A's historical evidence comparison. Saved text and metadata
stay intact; representative evidence and supporting reviews are annotated
`changed` or `unavailable` when current rows differ or disappear after re-ingestion.
These are read-time annotations, not mutations to stored snapshots. Insufficient
evidence and individual failures retain their original meaning.

Deleting a saved result affects only that run. Deleting an analysis target cascades
to both saved and unsaved runs, following the existing target lifecycle. Templates,
reviews, ordinary Q&A history, and saved analyses are otherwise untouched. A
**Save As** analysis copy has its own target and starts with no template-run history.

Apply with `cd backend && npm run db:migrate`. Existing tables, data, and migrations
are preserved. Use a separate `TEST_DATABASE_URL` for automated tests. The existing
full test and coverage commands below cover real PostgreSQL persistence and
restoration, partial runs, template deletion, changed/deleted review snapshots,
concurrent saves, ownership/authentication, malformed payloads, deletion/cascades,
API failures, UI retries, duplicate clicks, and analysis-switch races. AI is mocked.

### Manual verification

1. Apply migrations, start both development servers, sign in, and open an owned
   analysis with successfully ingested reviews. Create/select a multi-question
   template, run it, and verify ordered answers and evidence.
2. Choose **Save result**. Verify the success message, disabled saved button, and
   new history entry with the original name, date, and status. Reload, reopen
   the same analysis, and choose **Open result**. Verify answers, order, and
   expandable supporting reviews are restored with the historical label.
3. Watch browser network traffic: saving sends only the execution ID; reopening
   sends GET for the saved run, never POST to `template-executions` or Q&A. Stop
   and restart the backend without its OpenAI key and verify saved runs still open.
4. Rename/edit and then delete the original template. Return to the same analysis
   and verify the historical name, questions, and answers are unchanged.
5. Re-import a changed review dataset and reopen a run. Where evidence changed
   or disappeared, verify historical notices and the original saved text remain.
6. Cancel result deletion and confirm nothing changes. Confirm deletion, reload,
   and verify only that result disappeared; the template, reviews, and Q&A remain.
7. Switch analyses while opening/saving, and test unavailable API/session errors.
   Verify no stale result appears in another analysis and failures permit retry.
   Sign in as another user and verify the first user's runs are inaccessible.
8. Use automated tests for deterministic partial AI failures and storage failures;
   save/reopen partial results and confirm successful questions are preserved.

Current limits: saved lists are not paginated. Unsaved server snapshots are hidden
from history but retained until their analysis target is deleted; no TTL, cleanup
job, or draft recovery UI is introduced. Only explicit saves are browseable after
navigation. Template-run exports and live cross-tab synchronization are not part
of this story. Existing model/context limits still apply when generating a run.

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
