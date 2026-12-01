import { createHash } from 'node:crypto';
import type { AnalysisTarget } from '../db/schema.js';
import {
  type ReviewSource,
  ReviewSourceError,
  type SourceReview,
} from './reviewSource.js';
import { normalizeSourceReviews } from './reviewNormalization.js';

type FetchImplementation = typeof fetch;

interface PlaceReference {
  dataId?: string;
  placeId?: string;
  query?: string;
}

interface JsonRecord {
  [key: string]: unknown;
}

const SERP_API_ENDPOINT = 'https://serpapi.com/search.json';
const REQUEST_TIMEOUT_MS = 15_000;
const REVIEWS_PER_IMPORT = 10;
// Bound the number of paid provider requests made by a single button click.
const MAX_REVIEW_PAGES_PER_IMPORT = 25;
const SHORT_LINK_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl']);

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null
    ? (value as JsonRecord)
    : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function decodedUrlText(url: URL): string {
  try {
    return decodeURIComponent(url.toString());
  } catch {
    return url.toString();
  }
}

function extractPathQuery(url: URL, segment: 'place' | 'search') {
  const marker = `/maps/${segment}/`;
  const start = url.pathname.indexOf(marker);

  if (start < 0) {
    return undefined;
  }

  const value = url.pathname.slice(start + marker.length).split('/')[0];

  if (!value) {
    return undefined;
  }

  try {
    return decodeURIComponent(value.replaceAll('+', ' ')).trim() || undefined;
  } catch {
    return undefined;
  }
}

export function extractGoogleMapsPlaceReference(
  sourceUrl: string,
): PlaceReference {
  const url = new URL(sourceUrl);
  const decoded = decodedUrlText(url);
  // !5s can identify a containing building or floor before the actual place.
  // Only !1s identifies the place whose reviews we should request.
  const dataId = decoded.match(
    /!1s(0x[0-9a-f]+:0x[0-9a-f]+)(?=!|\/|[?&#]|$)/i,
  )?.[1];
  const placeId =
    url.searchParams.get('query_place_id') ??
    decoded.match(/(?:!1s|\b)(ChI[A-Za-z0-9_-]+)/)?.[1];
  const query =
    url.searchParams.get('query')?.trim() ||
    url.searchParams.get('q')?.trim() ||
    extractPathQuery(url, 'place') ||
    extractPathQuery(url, 'search');

  return {
    ...(dataId ? { dataId } : {}),
    ...(placeId ? { placeId } : {}),
    ...(query ? { query } : {}),
  };
}

function chooseLocalResult(
  payload: JsonRecord,
  entityName: string,
): JsonRecord {
  const localResults = Array.isArray(payload.local_results)
    ? payload.local_results
        .map(asRecord)
        .filter((result) => result !== undefined)
    : [];

  if (localResults.length === 0) {
    throw new ReviewSourceError(
      'No Google Maps place could be resolved from the target source URL.',
    );
  }

  const normalizedEntityName = entityName.trim().toLocaleLowerCase();

  return (
    localResults.find(
      (result) =>
        asNonEmptyString(result.title)?.toLocaleLowerCase() ===
        normalizedEntityName,
    ) ?? localResults[0]!
  );
}

function sourceReviewsFromPayload(payload: JsonRecord): SourceReview[] {
  if (!Array.isArray(payload.reviews)) {
    return [];
  }

  return payload.reviews.flatMap((value) => {
    const review = asRecord(value);

    if (!review) {
      return [];
    }

    const user = asRecord(review.user);
    const extractedSnippet = asRecord(review.extracted_snippet);

    const reviewText = extractedSnippet?.original ?? review.snippet;
    // Some provider entries omit review_id. Use a stable fallback so repeated
    // imports can still identify those entries and avoid duplicates.
    const sourceReviewId =
      asNonEmptyString(review.review_id) ??
      asNonEmptyString(review.link) ??
      `fingerprint:${createHash('sha256')
        .update(
          JSON.stringify([
            reviewText,
            review.rating,
            user?.name,
            review.iso_date ?? review.iso_date_of_last_edit,
          ]),
        )
        .digest('hex')}`;

    return [
      {
        sourceReviewId,
        reviewText,
        rating: review.rating,
        reviewerName: user?.name,
        reviewedAt: review.iso_date ?? review.iso_date_of_last_edit,
        reviewUrl: review.link,
      },
    ];
  });
}

export class SerpApiGoogleMapsReviewSource implements ReviewSource {
  constructor(
    private readonly apiKey: string,
    private readonly fetchImplementation: FetchImplementation = fetch,
  ) {
    if (apiKey.trim().length === 0) {
      throw new Error('SERPAPI_API_KEY is required for review ingestion.');
    }
  }

  private async request(
    parameters: Record<string, string>,
  ): Promise<JsonRecord> {
    const url = new URL(SERP_API_ENDPOINT);

    for (const [name, value] of Object.entries(parameters)) {
      url.searchParams.set(name, value);
    }

    url.searchParams.set('api_key', this.apiKey);

    let response: Response;

    try {
      response = await this.fetchImplementation(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ReviewSourceError(
        'The Google Maps review service could not be reached.',
      );
    }

    if (!response.ok) {
      throw new ReviewSourceError(
        'The Google Maps review service rejected the request.',
      );
    }

    let payload: unknown;

    try {
      payload = await response.json();
    } catch {
      throw new ReviewSourceError(
        'The Google Maps review service returned an invalid response.',
      );
    }

    const record = asRecord(payload);

    if (!record) {
      throw new ReviewSourceError(
        'The Google Maps review service returned an invalid response.',
      );
    }

    const providerError = asNonEmptyString(record.error);

    if (providerError) {
      throw new ReviewSourceError(
        'The Google Maps review service could not process this source URL.',
      );
    }

    return record;
  }

  private async resolveShortLink(sourceUrl: string): Promise<string> {
    const url = new URL(sourceUrl);

    if (!SHORT_LINK_HOSTS.has(url.hostname)) {
      return sourceUrl;
    }

    let response: Response;

    try {
      response = await this.fetchImplementation(url, {
        method: 'HEAD',
        redirect: 'follow',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ReviewSourceError(
        'The Google Maps short URL could not be resolved.',
      );
    }

    if (!response.ok || !response.url) {
      throw new ReviewSourceError(
        'The Google Maps short URL could not be resolved.',
      );
    }

    const resolvedUrl = new URL(response.url);
    const isGoogleHost =
      resolvedUrl.hostname === 'maps.google.com' ||
      /^(?:www\.)?google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(
        resolvedUrl.hostname,
      );

    if (resolvedUrl.protocol !== 'https:' || !isGoogleHost) {
      throw new ReviewSourceError(
        'The Google Maps short URL redirected to an unsupported location.',
      );
    }

    return resolvedUrl.toString();
  }

  async fetchReviews(
    target: AnalysisTarget,
    excludedSourceReviewIds: ReadonlySet<string> = new Set(),
  ): Promise<readonly SourceReview[]> {
    const resolvedSourceUrl = await this.resolveShortLink(target.sourceUrl);
    const reference = extractGoogleMapsPlaceReference(resolvedSourceUrl);
    let dataId = reference.dataId;
    let placeId = reference.placeId;

    if (!dataId && !placeId) {
      if (!reference.query) {
        throw new ReviewSourceError(
          'The Google Maps source URL does not contain a usable place reference.',
        );
      }

      const searchResult = await this.request({
        engine: 'google_maps',
        type: 'search',
        q: reference.query,
      });
      const place = chooseLocalResult(searchResult, target.entityName);
      dataId = asNonEmptyString(place.data_id);
      placeId = asNonEmptyString(place.place_id);

      if (!dataId && !placeId) {
        throw new ReviewSourceError(
          'The Google Maps place did not include a review identifier.',
        );
      }
    }

    // SerpApi returns the first page by default. Each refresh starts at page
    // one, reconciles reviews it sees again, then walks forward until it finds
    // up to ten reviews not already stored.
    // We deliberately do not persist next_page_token values: provider tokens
    // may expire between separate button clicks, and saved reviews are the
    // durable source of truth for determining which records are new.
    const seenIds = new Set<string>();
    const seenPageTokens = new Set<string>();
    const fetchedReviews: SourceReview[] = [];
    let validReviewCount = 0;
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_REVIEW_PAGES_PER_IMPORT; page++) {
      const reviewPayload = await this.request({
        engine: 'google_maps_reviews',
        hl: 'en',
        sort_by: 'newestFirst',
        num: String(REVIEWS_PER_IMPORT),
        ...(dataId ? { data_id: dataId } : { place_id: placeId! }),
        ...(pageToken ? { next_page_token: pageToken } : {}),
      });

      for (const review of sourceReviewsFromPayload(reviewPayload)) {
        const reviewId = asNonEmptyString(review.sourceReviewId);

        if (reviewId && seenIds.has(reviewId)) continue;
        if (reviewId) seenIds.add(reviewId);

        // Include already-known reviews for reconciliation of edited rating,
        // text, or metadata. They do not use up the 10 NEW-review quota.
        fetchedReviews.push(review);
        const isValid = normalizeSourceReviews([review]).reviews.length > 0;
        if (isValid && (!reviewId || !excludedSourceReviewIds.has(reviewId))) {
          validReviewCount++;
          if (validReviewCount === REVIEWS_PER_IMPORT) return fetchedReviews;
        }
      }

      const pagination = asRecord(reviewPayload.serpapi_pagination);
      const nextToken = asNonEmptyString(pagination?.next_page_token);
      if (!nextToken || seenPageTokens.has(nextToken)) return fetchedReviews;
      seenPageTokens.add(nextToken);
      pageToken = nextToken;
    }

    // Don't claim to have reached the end if a safety limit interrupted us.
    // Returning a partial batch is safe: the service merges it with saved data.
    return fetchedReviews;
  }
}
