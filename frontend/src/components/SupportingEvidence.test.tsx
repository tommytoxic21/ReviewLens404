import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import type { QaResponse, ReviewEvidence } from '../targetsApi';
import SupportingEvidence from './SupportingEvidence';

const review: ReviewEvidence = {
  id: 'persisted-review-1',
  analysisTargetId: 'target-a',
  text: 'Friendly staff.\nThe wait was short.',
  rating: 4.5,
  reviewerName: 'Alex',
  reviewedAt: '2026-11-30',
  sourceReviewId: 'provider-review-1',
  reviewUrl: 'https://example.com/review/1',
};
const response: QaResponse = {
  status: 'answered',
  answer: 'Reviewers praise the service.',
  reviewsUsed: 20,
  totalReviews: 30,
  evidence: [review],
};
afterEach(cleanup);

describe('S3-013 supporting evidence', () => {
  it('shows exact excerpts, available metadata, safe source links, and persisted identities in supplied order', () => {
    render(
      <SupportingEvidence
        response={{
          ...response,
          evidence: [
            review,
            {
              ...review,
              id: 'persisted-review-2',
              sourceReviewId: null,
              text: 'A longer wait.',
              reviewerName: null,
              reviewedAt: null,
              reviewUrl: null,
              rating: 2,
            },
          ],
        }}
        targetId="target-a"
      />,
    );
    const section = screen.getByRole('region', { name: 'Supporting Evidence' });
    const cards = within(section).getAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(cards[0]!.querySelector('blockquote')!.textContent).toBe(
      review.text,
    );
    expect(within(cards[0]!).getByText('Alex')).toBeInTheDocument();
    expect(within(cards[0]!).getByRole('img')).toHaveAccessibleName(
      '4.5 out of 5 stars',
    );
    expect(within(cards[0]!).getByText('Nov 30, 2026')).toHaveAttribute(
      'datetime',
      review.reviewedAt,
    );
    expect(
      within(cards[0]!).getByText('persisted-review-1'),
    ).toBeInTheDocument();
    expect(
      within(cards[0]!).getByText('provider-review-1'),
    ).toBeInTheDocument();
    expect(within(cards[0]!).getByRole('link')).toHaveAttribute(
      'href',
      review.reviewUrl,
    );
    expect(within(cards[0]!).getByRole('link')).toHaveAttribute(
      'rel',
      'noopener noreferrer',
    );
    expect(
      within(cards[1]!).getByText('Reviewer name unavailable'),
    ).toBeInTheDocument();
    expect(within(cards[1]!).queryByRole('link')).not.toBeInTheDocument();
    expect(cards[1]!.querySelector('time')).toBeNull();
    expect(
      within(cards[1]!).queryByText('Source review ID'),
    ).not.toBeInTheDocument();
  });

  it('S3-014: expands and collapses the larger saved set with full text and availability labels', () => {
    const supportingReviews = Array.from({ length: 6 }, (_, index) => ({
      ...review,
      id: `selected-${index}`,
      text: `Full supporting review ${index}.`,
      availability:
        index === 0
          ? ('changed' as const)
          : index === 1
            ? ('unavailable' as const)
            : undefined,
    }));
    render(
      <SupportingEvidence
        response={{ ...response, supportingReviews }}
        targetId="target-a"
      />,
    );
    expect(
      screen.getByRole('region', { name: 'Saved supporting reviews' }),
    ).not.toBeVisible();
    const toggle = screen.getByText('View Supporting Reviews (6)');
    fireEvent.click(toggle);
    const list = screen.getByRole('region', {
      name: 'Saved supporting reviews',
    });
    expect(within(list).getAllByRole('article')).toHaveLength(6);
    expect(
      within(list).getByText('Full supporting review 5.'),
    ).toBeInTheDocument();
    expect(within(list).getByText('selected-5')).toBeInTheDocument();
    expect(
      within(list).getByText('Changed since this answer. Saved version shown.'),
    ).toBeVisible();
    expect(
      within(list).getByText(
        'No longer in the current dataset. Saved version shown.',
      ),
    ).toBeVisible();
    expect(screen.getByText(/not the complete review dataset/)).toBeVisible();
    fireEvent.click(toggle);
    expect(
      screen.getByRole('region', { name: 'Saved supporting reviews' }),
    ).not.toBeVisible();
    expect(
      screen.getByRole('region', { name: 'Supporting Evidence' }),
    ).toBeInTheDocument();
  });

  it.each([
    undefined,
    [],
    [review],
    [
      { ...review, analysisTargetId: 'another-target' },
      { ...review, analysisTargetId: undefined },
    ],
  ])(
    'S3-014: omits the control when there is no larger valid set',
    (supportingReviews) => {
      render(
        <SupportingEvidence
          response={{ ...response, supportingReviews }}
          targetId="target-a"
        />,
      );
      expect(
        screen.queryByText(/View Supporting Reviews/),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('region', { name: 'Supporting Evidence' }),
      ).toBeInTheDocument();
    },
  );

  it('renders text literally and tolerates missing metadata or relative dates', () => {
    render(
      <SupportingEvidence
        response={{
          ...response,
          evidence: [
            {
              id: 'review-1',
              analysisTargetId: 'target-a',
              text: '<script>alert("fake")</script>',
              reviewedAt: '2 months ago',
              rating: 3,
              reviewUrl: 'javascript:alert(1)',
            },
            {
              id: 'review-2',
              analysisTargetId: 'target-a',
              text: 'Another excerpt.',
              reviewedAt: null,
              rating: 4,
            },
          ],
        }}
      />,
    );
    expect(
      screen.getByText('<script>alert("fake")</script>'),
    ).toBeInTheDocument();
    expect(screen.getByText('2 months ago').tagName).toBe('SPAN');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    { ...response, evidence: undefined },
    { ...response, evidence: [] },
    { ...response, evidence: [{ ...review, analysisTargetId: undefined }] },
    { ...response, status: 'insufficient_evidence' as const },
    {
      ...response,
      evidence: [{ ...review, analysisTargetId: 'another-target' }],
    },
  ])(
    'does not show a misleading or empty section for unavailable, legacy, refused, or other-target evidence',
    (answer) => {
      const { container } = render(
        <SupportingEvidence response={answer} targetId="target-a" />,
      );
      expect(container).toBeEmptyDOMElement();
    },
  );
});
