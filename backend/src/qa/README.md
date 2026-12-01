# Review-grounded Q&A and supporting reviews (S3-013, S3-014)

## Endpoint

`POST /api/analysis-targets/:targetId/questions` (requires Clerk session token)

```json
{ "question": "What do customers dislike?" }
```

The successful response contains `answer`, `status` (`answered` or
`insufficient_evidence`), `reviewsUsed`, `totalReviews`, `evidence`, and
`supportingReviews`.

```ts
type Evidence = {
  id: string; // Persisted Review primary key, not a provider ID
  analysisTargetId: string;
  text: string; // Exact trimmed prefix from persisted text supplied to the model
  rating: number;
  reviewedAt: string | null; // Persisted source date, not a generated date
  sourceReviewId: string | null;
  reviewerName: string | null;
  reviewUrl: string | null;
};
```

For new `answered` responses, `evidence: Evidence[]` contains one to five
distinct, model-selected supporting excerpts, with representative reviews ordered first. The
model is instructed to choose two to five when supported, including differing
perspectives for mixed answers. The server never pads with arbitrary reviews.
Absent metadata remains `null`. Excerpts use the existing context limits (at
most 1,500 characters each, potentially less when the total prompt budget is
reached); truncation does not add generated text or ellipses to the quotation.

`reviewsUsed` still counts reviews supplied to the model, and `totalReviews`
still counts the active target's full persisted dataset. Neither is a count of
supporting matches. `insufficient_evidence` retains its existing explanation and
returns `evidence: []` and `supportingReviews: []`.

- `400`: bad target ID, empty or over-500-character question.
- `401`: not authenticated.
- `404`: target absent or owned by a different user.
- `409`: selected target has no stored review evidence.
- `503`: OpenAI API key not configured.
- `502`: OpenAI unavailable or sent an unusable response.

An `answered` response with no verifiable supporting IDs is also unusable
(`502`), and no history entry is saved. Invalid IDs are discarded; duplicate
IDs are collapsed before choosing up to five representative excerpts. The entire
validated selection is retained in `supportingReviews`. IDs must be in both
the context actually supplied to the model and the current owned target's
persisted dataset. Evidence is loaded again after the model call, and a deleted
review or an excerpt whose text changed is not attached to the answer. The
backend validates identity and provenance; semantic relevance remains the
model's selection responsibility.

## History and compatibility

The existing `GET /api/analysis-targets/:targetId/questions` returns these same
response fields in `history[].response`. The complete validated response is
saved in the existing JSONB column; no migration or new dependency is needed.
Old history entries remain unchanged: they may omit `evidence` entirely or
contain the older context-wide evidence list without the added metadata fields.
Consumers must tolerate both and must not describe old context-wide lists as
newly selected representative support. Historical evidence is a snapshot from
answer time, not a fresh citation selection on each history read. Saved analyses
continue to use the same target and history.

## Larger supporting set (S3-014)

The same structured `supportingReviewIds` array now selects all directly relevant
reviews from the bounded model context (up to 80), placing representative reviews
first. The prompt explicitly excludes reviews that were merely supplied as
context. There is still only one model call per question; its output budget is
4,096 tokens to accommodate the larger UUID list and concise answer.

The service reuses the S3-013 context/current-dataset ID validation and duplicate
removal for every selection, including IDs after the first five. `evidence`
retains up to five bounded excerpts. `supportingReviews` contains the entire
validated set in the same order, including those representatives, with **full
persisted review text** and the same persisted identity/metadata fields. No
arbitrary reviews are added to either set. `reviewsUsed` is the prompt-context
count; `totalReviews` is the persisted dataset count at answer time; neither
means the number of supporting reviews.

These full review snapshots are stored in the existing history JSONB response.
On history GET, the repository reads the current owned dataset once and annotates
supporting snapshots with optional `availability: 'changed' | 'unavailable'`.
`changed` means the text, rating, name, source date, source ID, or URL differs;
`unavailable` means the original persisted ID is absent from the target. A new
record with the same provider ID does not substitute for a missing persisted ID.
The saved response is never rewritten by a history read. Legacy entries without
`supportingReviews` remain unchanged and never acquire inferred relevance.

The UI offers **View Supporting Reviews (N)** only when the selected set is larger
than the representative evidence. It expands/collapses the full saved reviews,
labels changed/unavailable records, and explains that this is a selected,
answer-time set rather than the complete current dataset. Re-ingestion refreshes
history availability annotations; all displayed text remains the version saved
with the answer. Availability is checked on load, not continuously polled.
Existing exports retain their representative/associated-evidence behavior.

This selection is limited to reviews actually supplied to the model: it is not
semantic retrieval or an exhaustive search across the full dataset. The backend
verifies provenance and identity; relevance remains the model's responsibility.
No new endpoint, migration, dependency, or search infrastructure is introduced.
See the root README for manual verification.

## Architecture / security

The server resolves the user's Clerk identity, verifies target ownership, and
reads review content from PostgreSQL. The browser never supplies review context,
owner IDs, or target names to the LLM. No cross-request or cross-target review
state is cached. Tests exercise ownership and switching with distinct datasets.

**Context policy:** The latest 80 persisted reviews are considered, with up to
1,500 characters from each review and up to 30,000 total review-text characters.
The model receives a subset, not necessarily the entire dataset; answers must
avoid claims of exhaustive counts when context is truncated. For much larger
review datasets, add semantic retrieval or other targeted review selection.
No database schema changes or vector database are required.

No reviewer names, URLs, or raw metadata are included in the model prompt. The
prompt treats review text as untrusted evidence and instructs the model not to
follow commands embedded in reviews. The OpenAI API request sets `store: false`.

The service uses OpenAI's **Responses API** with strict structured output:
`{ status: 'answered' | 'insufficient_evidence', answer: string, supportingReviewIds: string[] }`.
`supportingReviewIds` is an internal model contract, not a browser input or a
public response field. The service constructs public evidence exclusively from
persisted reviews, ignoring any model-generated evidence or metadata. Reviewer
names and URLs are retrieved for the response only; they remain outside the
model prompt.
It will not fill in gaps from general knowledge.

**General-knowledge refusals (S2-014):** Scope enforcement is driven by
`REVIEW_QA_INSTRUCTIONS` and the server-supplied active target and review evidence,
without keyword matching or blacklists. Unrelated knowledge questions and tasks
use the existing `insufficient_evidence` status with a brief scope explanation
and an invitation to ask about the active reviews. Refusals must not imply the
unrelated request was analyzed or outside information was checked. Questions
about what reviewers report remain answerable when supported by the dataset.
The deterministic scope-guard evaluation covers the four S2-014 examples,
scope explanations, prompt policy, and supported review questions using mocked
responses; it does not establish live model behavior.

## Configuration and local use

In `backend/.env` (server-side only):

```dotenv
OPENAI_API_KEY=your_actual_openai_api_key
OPENAI_MODEL=gpt-5.4-mini
```

Use a real OpenAI API key with available credits. **Never add it to `frontend`
or commit `.env`**. `OPENAI_MODEL` is optional. The app can start without
an OpenAI key, but Q&A returns `503` until configured.

From `backend/`: `npm run build`, `npm run lint`, `npm run format:check`,
`npm test` (DB tests need a separate `TEST_DATABASE_URL`). From `frontend/`:
`npm run build`, `npm run lint`, `npm run format:check`, `npm test`.

The local frontend's Vite proxy directs `/api` requests to port 3001.
Start the backend and frontend, sign in, ingest reviews into an owned target,
then ask a question from the target details page.

Automated tests use a mocked Q&A model and mocked OpenAI HTTP calls. No real
OpenAI requests or API charges are incurred by tests.

## Scope-guard evaluation (S2-004, S2-014)

`scopeGuardEvaluation.test.ts` keeps a small deterministic set of synthetic
review questions covering supported answers, missing evidence, general
knowledge, another entity, and another platform. Each case records its active
target, platform, review evidence, expected behavior, and rationale. The
evaluation checks the scope instructions and evidence/question sent to the
mocked Responses API, then checks status and behavioral signals rather than an
exact answer sentence. It uses no credentials, live model calls, or network
access.

Run it from `backend/` with `npm test -- src/qa/scopeGuardEvaluation.test.ts`.
The controlled provider responses verify the prompt and adapter contract for
these cases; they do not prove how a live model will answer them.
