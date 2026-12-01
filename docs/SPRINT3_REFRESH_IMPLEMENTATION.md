# Sprint 3: S3-009 through S3-012 — Review refresh

## User flow

Open an existing **My Places** analysis and select **Import reviews** again.
The same target is refreshed; a new target is **not** created.

- The server first verifies Clerk ownership of the target.
- A new `ingestion_attempts` record starts in `processing`.
- SerpApi walks through newer and older pages (bounded to 25 pages) looking
  for up to ten new *valid* reviews per click; previously seen reviews on those
  pages are also returned so revised text/ratings can be reconciled.
- Valid source data is normalized and deduplicated by identity.
- One database transaction inserts new reviews, updates already-present
  reviews with the same identity, and marks the attempt `succeeded`.
- Reviews absent from the provider's partial response are **never removed**.
- The response reports `attempt.savedCount` (new rows), `updatedCount`, and
  `dataset.reviewCount` / `dataset.averageRating` for the **complete** current
  persisted dataset. The workspace, review browser, Q&A, and future export
  operations read from this same review table.
- When the provider fails, supplies no usable data, or persistence fails, the
  transaction does not partially replace reviews. A `failed` attempt is
  recorded. Previously saved review data remains queryable and usable.

## Stable review identity

1. Prefer the review provider's original `sourceReviewId`.
2. SerpApi's adapter already generates `fingerprint:sha256(...)` IDs if the
   provider omits `review_id` and `link`.
3. For other sources without IDs, the ingestion service creates
   `fallback:sha256(...)` from normalized text, rating, reviewer, review date,
   and URL. Identical entries produce the same identity even across refreshes.
4. `reviews_target_source_review_id_unique` enforces uniqueness per target in
   PostgreSQL, including concurrent ingestion attempts. Existing historical
   rows with `NULL` source IDs are matched by fingerprint and upgraded when
   encountered again.

**Limitations:** A review without any stable provider ID cannot be recognized
across a change to the attributes used to make its fallback fingerprint.
The strategy is deterministic, but cannot infer identity when the provider
supplies no stable identity information. For stable source IDs, updated review
text, rating, and available metadata are reconciled in place.

## What `savedCount` means

`savedCount` is the number of **newly inserted** rows during this attempt, not
all current saved reviews. A zero-new-review refresh is successful when the
analysis already has usable data. Never derive the full dataset size from this
field. Use `dataset.reviewCount` or the `GET /api/analyses/:id/workspace`
`reviewCount` instead.

## API

`POST /api/analysis-targets/:targetId/ingestions` (Clerk authenticated)

Example response:

```json
{
  "attempt": {
    "status": "succeeded",
    "savedCount": 2,
    "receivedCount": 12,
    "rejectedCount": 1
  },
  "updatedCount": 1,
  "dataset": { "reviewCount": 42, "averageRating": 4.3 }
}
```

Other fields in `attempt` are retained as before. The frontend refreshes the
workspace after success or failure so the persisted status is visible.

## Tests

- `backend/src/reviews/reviewIdentity.test.ts`: deterministic identities
- `backend/src/reviews/serpApiGoogleMapsReviewSource.test.ts`: pagination
  still reaches new reviews while passing old ones through for reconciliation
- `backend/src/ingestion/ingestionService.test.ts`: partial provider batches,
  edit reconciliation, cumulative dataset, idempotence, fallback dedupe,
  failure preservation, cross-user authorization
- `backend/src/api/routes.test.ts`: authenticated endpoint, persisted summary,
  failure preservation, cross-user denial
- `frontend/src/App.test.tsx`: accumulated count and unchanged prior reviews

Run from each package directory:

```bash
npm ci
npm run format:check
npm run lint
npm run build
npm test
```

DB tests require a **separate** `TEST_DATABASE_URL` and migration setup as
specified in your project's existing backend documentation.
