import { describe, expect, it } from 'vitest';
import { toFilterDraft, validateReviewFilters } from './reviewFilters';

describe('review filter validation', () => {
  it('omits empty fields and accepts inclusive equal bounds and fractional ratings', () => {
    expect(validateReviewFilters(toFilterDraft({}))).toEqual({ filters: {} });
    const filters = {
      minRating: 3.5,
      maxRating: 3.5,
      startDate: '2024-02-29',
      endDate: '2024-02-29',
    };
    expect(validateReviewFilters(toFilterDraft(filters))).toEqual({ filters });
  });

  it.each([
    '0',
    '6',
    '-1',
    'NaN',
    'Infinity',
    '4stars',
    '0x4',
    '4e0',
    ' ',
    '9'.repeat(400),
  ])('rejects invalid ratings: %s', (value) => {
    expect(
      validateReviewFilters({ ...toFilterDraft({}), minRating: value }),
    ).toEqual({ error: 'Minimum rating must be a number from 1 to 5.' });
  });

  it.each([
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '0000-01-01',
    '2026-1-01',
    '01/01/2026',
    '2026-01-01T00:00:00Z',
    'yesterday',
  ])('rejects malformed or impossible dates: %s', (value) => {
    expect(
      validateReviewFilters({ ...toFilterDraft({}), endDate: value }),
    ).toEqual({ error: 'End date must be a valid date in YYYY-MM-DD format.' });
  });
});
