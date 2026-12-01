import type { ReviewFilters } from './targetsApi';

export interface ReviewFilterDraft {
  minRating: string;
  maxRating: string;
  startDate: string;
  endDate: string;
}

export function toFilterDraft(filters: ReviewFilters): ReviewFilterDraft {
  return {
    minRating: filters.minRating === undefined ? '' : String(filters.minRating),
    maxRating: filters.maxRating === undefined ? '' : String(filters.maxRating),
    startDate: filters.startDate ?? '',
    endDate: filters.endDate ?? '',
  };
}

/** Match the API contract; empty fields mean an omitted bound. */
export function validateReviewFilters(
  draft: ReviewFilterDraft,
):
  | { filters: ReviewFilters; error?: never }
  | { error: string; filters?: never } {
  const filters: ReviewFilters = {};
  for (const [name, label] of [
    ['minRating', 'Minimum rating'],
    ['maxRating', 'Maximum rating'],
  ] as const) {
    const value = draft[name];
    if (value === '') continue;
    if (
      !/^\d+(?:\.\d+)?$/.test(value) ||
      Number(value) < 1 ||
      Number(value) > 5
    ) {
      return { error: `${label} must be a number from 1 to 5.` };
    }
    filters[name] = Number(value);
  }
  for (const [name, label] of [
    ['startDate', 'Start date'],
    ['endDate', 'End date'],
  ] as const) {
    const value = draft[name];
    if (value === '') continue;
    const date = new Date(`${value}T00:00:00.000Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value.startsWith('0000') ||
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value
    ) {
      return { error: `${label} must be a valid date in YYYY-MM-DD format.` };
    }
    filters[name] = value;
  }
  if (
    filters.minRating !== undefined &&
    filters.maxRating !== undefined &&
    filters.minRating > filters.maxRating
  ) {
    return { error: 'Minimum rating must not exceed maximum rating.' };
  }
  if (
    filters.startDate &&
    filters.endDate &&
    filters.startDate > filters.endDate
  ) {
    return { error: 'Start date must not be after end date.' };
  }
  return { filters };
}
