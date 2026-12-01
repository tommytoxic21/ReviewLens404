export interface ReviewFilters {
  minRating?: number;
  maxRating?: number;
  startDate?: string;
  endDate?: string;
}

export class ReviewFilterValidationError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'ReviewFilterValidationError';
  }
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

/** Validate query strings without coercing blanks, arrays, or partial values. */
export function parseReviewFilters(
  query: Record<string, unknown>,
): ReviewFilters {
  const filters: ReviewFilters = {};
  for (const name of ['minRating', 'maxRating'] as const) {
    const value = query[name];
    if (value === undefined) continue;
    if (
      typeof value !== 'string' ||
      !/^\d+(?:\.\d+)?$/.test(value) ||
      !Number.isFinite(Number(value)) ||
      Number(value) < 1 ||
      Number(value) > 5
    ) {
      throw new ReviewFilterValidationError(
        `${name} must be a number from 1 to 5.`,
      );
    }
    filters[name] = Number(value);
  }

  for (const name of ['startDate', 'endDate'] as const) {
    const value = query[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !isCalendarDate(value)) {
      throw new ReviewFilterValidationError(
        `${name} must be a valid calendar date in YYYY-MM-DD format.`,
      );
    }
    filters[name] = value;
  }

  if (
    filters.minRating !== undefined &&
    filters.maxRating !== undefined &&
    filters.minRating > filters.maxRating
  ) {
    throw new ReviewFilterValidationError(
      'minRating must not exceed maxRating.',
    );
  }
  if (
    filters.startDate !== undefined &&
    filters.endDate !== undefined &&
    filters.startDate > filters.endDate
  ) {
    throw new ReviewFilterValidationError('startDate must not exceed endDate.');
  }
  return filters;
}

/**
 * Only unambiguous absolute source dates participate in filtering. Do not use
 * permissive Date.parse on arbitrary legacy text or infer dates from createdAt.
 */
export function sourceReviewCalendarDate(value: string | null): string | null {
  if (value === null) return null;
  const source = value.trim();
  if (isCalendarDate(source)) return source;

  const timestamp = source.match(
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/,
  );
  if (!timestamp || !isCalendarDate(timestamp[1]!)) return null;

  const date = new Date(source);
  if (
    !Number.isFinite(date.getTime()) ||
    date.getUTCFullYear() < 1 ||
    date.getUTCFullYear() > 9999
  ) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}
