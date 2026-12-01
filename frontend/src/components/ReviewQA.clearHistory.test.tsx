import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import type { QaHistoryEntry, QaResponse } from '../targetsApi';
import ReviewQA from './ReviewQA';

const entry: QaHistoryEntry = {
  id: 'history-1',
  analysisTargetId: 'target-a',
  question: 'How is the service?',
  response: {
    status: 'answered',
    answer: 'Customers praise the friendly staff.',
    reviewsUsed: 20,
    totalReviews: 20,
  },
  createdAt: '2026-12-01T06:44:42.864Z',
};

const secondEntry: QaHistoryEntry = {
  ...entry,
  id: 'history-b',
  analysisTargetId: 'target-b',
  response: {
    ...entry.response,
    answer: 'Target B has excellent customer service.',
  },
};

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('S3-008 Clear Q&A History', () => {
  it('clears displayed history after successful deletion', async () => {
    const onClearHistory = vi.fn().mockResolvedValue(undefined);

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={vi.fn()}
        onLoadHistory={vi.fn().mockResolvedValue([entry])}
        onClearHistory={onClearHistory}
      />,
    );

    expect(await screen.findByText(entry.response.answer)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear History' }));

    expect(
      await screen.findByText('No saved questions yet.'),
    ).toBeInTheDocument();

    expect(window.confirm).toHaveBeenCalledOnce();
    expect(onClearHistory).toHaveBeenCalledOnce();

    expect(screen.queryByText(entry.response.answer)).not.toBeInTheDocument();

    expect(
      screen.getByRole('button', { name: 'Clear History' }),
    ).toBeDisabled();
  });

  it('does not delete history when confirmation is cancelled', async () => {
    vi.mocked(window.confirm).mockReturnValue(false);

    const onClearHistory = vi.fn();

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={vi.fn()}
        onLoadHistory={vi.fn().mockResolvedValue([entry])}
        onClearHistory={onClearHistory}
      />,
    );

    await screen.findByText(entry.response.answer);

    fireEvent.click(screen.getByRole('button', { name: 'Clear History' }));

    expect(window.confirm).toHaveBeenCalledOnce();
    expect(onClearHistory).not.toHaveBeenCalled();

    expect(screen.getByText(entry.response.answer)).toBeInTheDocument();
  });

  it('preserves history and displays an error when deletion fails', async () => {
    const onClearHistory = vi
      .fn()
      .mockRejectedValue(new Error('History deletion failed.'));

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={vi.fn()}
        onLoadHistory={vi.fn().mockResolvedValue([entry])}
        onClearHistory={onClearHistory}
      />,
    );

    await screen.findByText(entry.response.answer);

    fireEvent.click(screen.getByRole('button', { name: 'Clear History' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'History deletion failed.',
    );

    expect(screen.getByText(entry.response.answer)).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Clear History' })).toBeEnabled();
  });

  it('disables clearing when history is empty', async () => {
    const onClearHistory = vi.fn();

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={vi.fn()}
        onLoadHistory={vi.fn().mockResolvedValue([])}
        onClearHistory={onClearHistory}
      />,
    );

    await screen.findByText('No saved questions yet.');

    expect(
      screen.getByRole('button', { name: 'Clear History' }),
    ).toBeDisabled();

    expect(onClearHistory).not.toHaveBeenCalled();
  });

  it('preserves history while deletion is pending and prevents new questions', async () => {
    let resolveClear!: () => void;

    const onClearHistory = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve;
        }),
    );

    const onAsk = vi.fn();

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={onAsk}
        onLoadHistory={vi.fn().mockResolvedValue([entry])}
        onClearHistory={onClearHistory}
      />,
    );

    await screen.findByText(entry.response.answer);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: 'What do customers like?' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Clear History' }));

    expect(screen.getByRole('status')).toHaveTextContent(
      'Clearing Q&A history',
    );

    expect(screen.getByText(entry.response.answer)).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Clearing…' })).toBeDisabled();

    expect(
      screen.getByRole('button', { name: 'Ask ReviewLens' }),
    ).toBeDisabled();

    expect(screen.getByLabelText(/your question/i)).toBeDisabled();

    expect(onAsk).not.toHaveBeenCalled();

    await act(async () => {
      resolveClear();
    });

    expect(screen.getByText('No saved questions yet.')).toBeInTheDocument();

    expect(
      screen.getByRole('button', { name: 'Ask ReviewLens' }),
    ).toBeEnabled();
  });

  it('prevents clearing while a question is being answered', async () => {
    let resolveAnswer!: (answer: QaResponse) => void;

    const onAsk = vi.fn(
      () =>
        new Promise<QaResponse>((resolve) => {
          resolveAnswer = resolve;
        }),
    );

    const onClearHistory = vi.fn();

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={onAsk}
        onLoadHistory={vi.fn().mockResolvedValue([entry])}
        onClearHistory={onClearHistory}
      />,
    );

    await screen.findByText(entry.response.answer);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: 'What do customers like?' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));

    expect(
      screen.getByRole('button', { name: 'Clear History' }),
    ).toBeDisabled();

    expect(onClearHistory).not.toHaveBeenCalled();

    await act(async () => {
      resolveAnswer({ ...entry.response, answer: 'Another answer.' });
    });
  });

  it('allows history deletion even when no reviews are available', async () => {
    const onClearHistory = vi.fn().mockResolvedValue(undefined);

    render(
      <ReviewQA
        targetName="Target A"
        onAsk={vi.fn()}
        canAsk={false}
        onLoadHistory={vi.fn().mockResolvedValue([entry])}
        onClearHistory={onClearHistory}
      />,
    );

    await screen.findByText(entry.response.answer);

    fireEvent.click(screen.getByRole('button', { name: 'Clear History' }));

    expect(
      await screen.findByText('No saved questions yet.'),
    ).toBeInTheDocument();

    expect(onClearHistory).toHaveBeenCalledOnce();

    expect(
      screen.queryByRole('button', { name: 'Ask ReviewLens' }),
    ).not.toBeInTheDocument();
  });

  it('does not remove another target history when an old deletion finishes', async () => {
    let resolveClear!: () => void;

    const clearTargetA = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve;
        }),
    );

    const clearTargetB = vi.fn();

    const { rerender } = render(
      <ReviewQA
        key="target-a"
        targetName="Target A"
        onAsk={vi.fn()}
        onLoadHistory={vi.fn().mockResolvedValue([entry])}
        onClearHistory={clearTargetA}
      />,
    );

    await screen.findByText(entry.response.answer);

    fireEvent.click(screen.getByRole('button', { name: 'Clear History' }));

    rerender(
      <ReviewQA
        key="target-b"
        targetName="Target B"
        onAsk={vi.fn()}
        onLoadHistory={vi.fn().mockResolvedValue([secondEntry])}
        onClearHistory={clearTargetB}
      />,
    );

    expect(
      await screen.findByText(secondEntry.response.answer),
    ).toBeInTheDocument();

    await act(async () => {
      resolveClear();
    });

    expect(screen.getByText(secondEntry.response.answer)).toBeInTheDocument();

    expect(screen.queryByText(entry.response.answer)).not.toBeInTheDocument();

    expect(clearTargetA).toHaveBeenCalledOnce();
    expect(clearTargetB).not.toHaveBeenCalled();
  });
});
