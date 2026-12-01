import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { QaHistoryEntry } from '../targetsApi';
import ReviewQA from './ReviewQA';

const first: QaHistoryEntry = {
  id: 'history-1',
  analysisTargetId: 'target-a',
  question: 'What do customers like?',
  response: {
    status: 'answered',
    answer: 'Customers praise the food.',
    reviewsUsed: 10,
    totalReviews: 10,
  },
  createdAt: '2026-12-01T06:44:42.864Z',
};

const second: QaHistoryEntry = {
  ...first,
  id: 'history-2',
  question: 'How is the service?',
  response: {
    ...first.response,
    answer: 'Customers describe friendly service.',
  },
  createdAt: '2026-12-01T06:44:47.887Z',
};

const targetB: QaHistoryEntry = {
  ...first,
  id: 'history-b',
  analysisTargetId: 'target-b',
  question: 'Is parking available?',
  response: {
    ...first.response,
    answer: 'Target B has available parking.',
  },
};

afterEach(() => {
  cleanup();
});

describe('S3-007 Q&A history restoration', () => {
  it('restores saved questions when the component mounts', async () => {
    const onAsk = vi.fn();
    const onLoadHistory = vi.fn().mockResolvedValue([first, second]);

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={onAsk}
        onLoadHistory={onLoadHistory}
      />,
    );

    expect(await screen.findByText(first.response.answer)).toBeInTheDocument();

    expect(screen.getByText(second.response.answer)).toBeInTheDocument();

    expect(onLoadHistory).toHaveBeenCalledOnce();
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('refreshes history after asking a new question without duplicating answers', async () => {
    const onAsk = vi.fn().mockResolvedValue(second.response);

    const onLoadHistory = vi
      .fn()
      .mockResolvedValueOnce([first])
      .mockResolvedValueOnce([first, second]);

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={onAsk}
        onLoadHistory={onLoadHistory}
      />,
    );

    await screen.findByText(first.response.answer);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: second.question },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));

    expect(await screen.findByText(second.response.answer)).toBeInTheDocument();

    expect(onAsk).toHaveBeenCalledExactlyOnceWith(second.question);
    // The immediate POST response can render before the separate history GET.
    await screen.findByText('Latest response displayed above.');
    expect(onLoadHistory).toHaveBeenCalledTimes(2);

    expect(screen.getAllByText(first.response.answer)).toHaveLength(1);

    expect(screen.getAllByText(second.response.answer)).toHaveLength(1);
  });

  it('preserves previous history when asking a new question fails', async () => {
    const onAsk = vi
      .fn()
      .mockRejectedValue(new Error('AI service unavailable.'));

    const onLoadHistory = vi.fn().mockResolvedValue([first]);

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={onAsk}
        onLoadHistory={onLoadHistory}
      />,
    );

    await screen.findByText(first.response.answer);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: second.question },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'AI service unavailable.',
    );

    expect(screen.getByText(first.response.answer)).toBeInTheDocument();

    expect(onLoadHistory).toHaveBeenCalledOnce();
  });

  it('ignores a delayed history response from a previous target', async () => {
    let resolveOldHistory!: (records: QaHistoryEntry[]) => void;

    const loadFirstTarget = vi.fn(
      () =>
        new Promise<QaHistoryEntry[]>((resolve) => {
          resolveOldHistory = resolve;
        }),
    );

    const loadSecondTarget = vi.fn().mockResolvedValue([targetB]);
    const onAsk = vi.fn();

    const { rerender } = render(
      <ReviewQA
        key="target-a"
        targetName="Target A"
        onAsk={onAsk}
        onLoadHistory={loadFirstTarget}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Loading Q&A history');

    rerender(
      <ReviewQA
        key="target-b"
        targetName="Target B"
        onAsk={onAsk}
        onLoadHistory={loadSecondTarget}
      />,
    );

    expect(
      await screen.findByText(targetB.response.answer),
    ).toBeInTheDocument();

    await act(async () => {
      resolveOldHistory([first]);
    });

    expect(screen.queryByText(first.response.answer)).not.toBeInTheDocument();

    expect(screen.getByText(targetB.response.answer)).toBeInTheDocument();
  });

  it('allows retrying after history retrieval fails', async () => {
    const onLoadHistory = vi
      .fn()
      .mockRejectedValueOnce(new Error('Unable to retrieve history.'))
      .mockResolvedValueOnce([first]);

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={vi.fn()}
        onLoadHistory={onLoadHistory}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Unable to retrieve history.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry history' }));

    expect(await screen.findByText(first.response.answer)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    expect(onLoadHistory).toHaveBeenCalledTimes(2);
  });

  it('restores history even when new questions are unavailable', async () => {
    render(
      <ReviewQA
        targetName="Target A"
        onAsk={vi.fn()}
        canAsk={false}
        onLoadHistory={vi.fn().mockResolvedValue([first])}
      />,
    );

    expect(await screen.findByText(first.response.answer)).toBeInTheDocument();

    expect(screen.queryByLabelText(/your question/i)).not.toBeInTheDocument();

    expect(
      screen.queryByRole('button', { name: 'Ask ReviewLens' }),
    ).not.toBeInTheDocument();
  });
});
