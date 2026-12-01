import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { QaHistoryEntry } from '../targetsApi';
import QaHistoryList from './QaHistoryList';

const first: QaHistoryEntry = {
  id: 'history-1',
  analysisTargetId: 'target-a',
  question: 'How is the service?',
  response: {
    status: 'answered',
    answer: 'Customers praise the friendly staff.',
    reviewsUsed: 20,
    totalReviews: 25,
  },
  createdAt: '2026-12-01T06:44:42.864Z',
};

const second: QaHistoryEntry = {
  ...first,
  id: 'history-2',
  question: 'Is parking available?',
  response: {
    status: 'insufficient_evidence',
    answer: 'The reviews do not mention parking.',
    reviewsUsed: 20,
    totalReviews: 25,
  },
  createdAt: '2026-12-01T06:44:47.887Z',
};

afterEach(() => {
  cleanup();
});

describe('S3-007 Q&A history display', () => {
  it('displays an empty state when no history exists', () => {
    render(<QaHistoryList history={[]} />);

    expect(screen.getByText('No saved questions yet.')).toBeInTheDocument();
  });

  it('displays saved questions and responses in the supplied order', () => {
    render(<QaHistoryList history={[first, second]} />);

    const records = screen.getAllByRole('listitem');

    expect(records).toHaveLength(2);

    expect(within(records[0]!).getByText(first.question)).toBeInTheDocument();

    expect(
      within(records[0]!).getByText(first.response.answer),
    ).toBeInTheDocument();

    expect(within(records[1]!).getByText(second.question)).toBeInTheDocument();

    expect(
      within(records[1]!).getByText(second.response.answer),
    ).toBeInTheDocument();
  });

  it('displays the stored timestamp and review counts', () => {
    render(<QaHistoryList history={[first]} />);

    expect(
      screen.getByText(new Date(first.createdAt).toLocaleString()),
    ).toHaveAttribute('datetime', first.createdAt);

    expect(screen.getByText('Based on 20 of 25 reviews.')).toBeInTheDocument();
  });

  it('identifies insufficient-evidence responses', () => {
    render(<QaHistoryList history={[second]} />);

    expect(screen.getByText('Insufficient evidence')).toBeInTheDocument();

    expect(screen.getByText(second.response.answer)).toBeInTheDocument();
  });
});
