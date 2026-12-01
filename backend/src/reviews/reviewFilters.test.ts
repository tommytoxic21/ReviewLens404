import { describe, expect, it } from 'vitest';
import { sourceReviewCalendarDate } from './reviewFilters.js';

describe('source review date interpretation', () => {
  it.each([
    ['2024-02-29', '2024-02-29'],
    [' 2026-01-02 ', '2026-01-02'],
    ['2026-01-02T23:59:59.999999Z', '2026-01-02'],
    ['2026-01-02T00:30:00+01:00', '2026-01-01'],
    ['2026-01-02T23:30:00-01:00', '2026-01-03'],
    ['0001-01-01', '0001-01-01'],
    ['9999-12-31', '9999-12-31'],
  ])('interprets %s as UTC calendar day %s', (source, expected) => {
    expect(sourceReviewCalendarDate(source)).toBe(expected);
  });

  it.each([
    null,
    '',
    '   ',
    '2 weeks ago',
    'yesterday',
    'January 2, 2026',
    '01/02/2026',
    '2026-1-2',
    '2026-01',
    'not a date',
    '2026-02-29',
    '2026-04-31',
    '2026-00-10',
    '2026-13-10',
    '2026-01-00',
    '0000-01-01',
    '2026-02-30T12:00:00Z',
    '2026-01-02T24:00:00Z',
    '2026-01-02T12:60:00Z',
    '2026-01-02T12:00:60Z',
    '2026-01-02T12:00:00+24:00',
    '2026-01-02T12:00:00+01:60',
    '2026-01-02T12:00:00',
    '2026-01-02 12:00:00',
    '2026-01-02T12:00Z',
    '0001-01-01T00:00:00+01:00',
    '9999-12-31T23:59:59-01:00',
  ])('does not guess a source date from %s', (source) => {
    expect(sourceReviewCalendarDate(source)).toBeNull();
  });
});
