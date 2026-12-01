import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import type { QaHistoryEntry } from '../targetsApi';
import ReviewQA from './ReviewQA';

const older: QaHistoryEntry = {
  id: 'history-1',
  analysisTargetId: 'target-a',
  question: 'What do customers complain about most?',
  response: {
    status: 'answered',
    answer: 'Customers complain about long waits.',
    reviewsUsed: 20,
    totalReviews: 20,
  },
  createdAt: '2026-12-01T07:52:37.000Z',
};

const newer: QaHistoryEntry = {
  ...older,
  id: 'history-2',
  question: 'How is the service?',
  response: {
    ...older.response,
    answer: 'Customers describe mixed service quality.',
    evidence: [
      {
        id: 'review-1',
        analysisTargetId: 'target-a',
        text: 'Staff were friendly, but the wait was long.',
        rating: 3,
        reviewedAt: null,
      },
    ],
  },
  createdAt: '2026-12-01T07:53:13.000Z',
};

newer.response.supportingReviews = [
  {
    ...newer.response.evidence![0]!,
    text: 'Full persisted review: friendly staff and long waits.',
  },
  {
    id: 'review-2',
    analysisTargetId: 'target-a',
    text: 'Another relevant review.',
    rating: 4,
    reviewedAt: null,
  },
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Q&A response presentation', () => {
  it('displays restored history newest first', async () => {
    render(
      <ReviewQA
        targetName="Starbucks"
        onAsk={vi.fn()}
        onLoadHistory={vi.fn().mockResolvedValue([older, newer])}
      />,
    );

    await screen.findByText(newer.response.answer);
    fireEvent.click(screen.getByText('View Supporting Reviews (2)'));
    expect(
      screen.getByRole('region', { name: 'Saved supporting reviews' }),
    ).toHaveTextContent(
      'Full persisted review: friendly staff and long waits.',
    );
    expect(
      screen.getByRole('region', { name: 'Supporting Evidence' }),
    ).toHaveTextContent(newer.response.evidence![0]!.text);

    const history = screen.getByRole('region', {
      name: 'Q&A history',
    });

    const entries = within(history).getAllByRole('listitem');

    expect(entries).toHaveLength(2);

    expect(entries[0]).toHaveTextContent(newer.question);
    expect(entries[1]).toHaveTextContent(older.question);
  });

  it('displays the latest answer immediately before history retrieval finishes', async () => {
    let resolveHistory!: (entries: QaHistoryEntry[]) => void;

    const pendingHistory = new Promise<QaHistoryEntry[]>((resolve) => {
      resolveHistory = resolve;
    });

    const onLoadHistory = vi
      .fn()
      .mockResolvedValueOnce([older])
      .mockImplementationOnce(() => pendingHistory);

    render(
      <ReviewQA
        targetName="Starbucks"
        onAsk={vi.fn().mockResolvedValue(newer.response)}
        onLoadHistory={onLoadHistory}
      />,
    );

    await screen.findByText(older.response.answer);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: newer.question },
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Ask ReviewLens',
      }),
    );

    const response = await screen.findByRole('region', {
      name: 'ReviewLens answer',
    });

    expect(response).toHaveTextContent(newer.response.answer);
    expect(
      within(response).getByRole('region', { name: 'Supporting Evidence' }),
    ).toHaveTextContent(newer.response.evidence![0]!.text);

    expect(screen.getByText('Loading Q&A history…')).toBeInTheDocument();

    await act(async () => {
      resolveHistory([
        older,
        {
          ...newer,
          response: {
            ...newer.response,
            supportingReviews: newer.response.supportingReviews!.map(
              (review) => ({ ...review, availability: 'unavailable' }),
            ),
          },
        },
      ]);
    });

    expect(response).toHaveTextContent(newer.response.answer);
    expect(
      within(response).getByRole('region', { name: 'Supporting Evidence' }),
    ).toHaveTextContent(newer.response.evidence![0]!.text);

    expect(screen.getAllByText(newer.response.answer)).toHaveLength(1);
    fireEvent.click(screen.getByText('View Supporting Reviews (2)'));
    expect(
      screen.getAllByText(
        'No longer in the current dataset. Saved version shown.',
      ),
    ).toHaveLength(2);

    const history = screen.getByRole('region', {
      name: 'Q&A history',
    });

    const entries = within(history).getAllByRole('listitem');

    expect(entries[0]).toHaveTextContent(newer.question);
    expect(entries[1]).toHaveTextContent(older.question);

    expect(entries[0]).toHaveTextContent('Latest response displayed above.');
  });

  it('preserves the immediate answer if history retrieval fails', async () => {
    const onLoadHistory = vi
      .fn()
      .mockResolvedValueOnce([older])
      .mockRejectedValueOnce(new Error('Unable to retrieve history.'));

    render(
      <ReviewQA
        targetName="Starbucks"
        onAsk={vi.fn().mockResolvedValue(newer.response)}
        onLoadHistory={onLoadHistory}
      />,
    );

    await screen.findByText(older.response.answer);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: newer.question },
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Ask ReviewLens',
      }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Unable to retrieve history.',
    );

    expect(
      screen.getByRole('region', {
        name: 'ReviewLens answer',
      }),
    ).toHaveTextContent(newer.response.answer);

    expect(screen.getByText(older.response.answer)).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Supporting Evidence' }),
    ).toHaveTextContent(newer.response.evidence![0]!.text);
  });

  it('removes both the immediate answer and saved history when clearing succeeds', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    const onClearHistory = vi.fn().mockResolvedValue(undefined);

    const onLoadHistory = vi
      .fn()
      .mockResolvedValueOnce([older])
      .mockResolvedValueOnce([older, newer]);

    render(
      <ReviewQA
        targetName="Starbucks"
        onAsk={vi.fn().mockResolvedValue(newer.response)}
        onLoadHistory={onLoadHistory}
        onClearHistory={onClearHistory}
      />,
    );

    await screen.findByText(older.response.answer);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: newer.question },
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Ask ReviewLens',
      }),
    );

    await screen.findByText('Latest response displayed above.');

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Clear History',
      }),
    );

    expect(
      await screen.findByText('No saved questions yet.'),
    ).toBeInTheDocument();

    expect(
      screen.queryByRole('region', {
        name: 'ReviewLens answer',
      }),
    ).not.toBeInTheDocument();

    expect(screen.queryByText(older.response.answer)).not.toBeInTheDocument();

    expect(screen.queryByText(newer.response.answer)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Supporting Evidence' }),
    ).not.toBeInTheDocument();

    expect(onClearHistory).toHaveBeenCalledOnce();
  });
});
