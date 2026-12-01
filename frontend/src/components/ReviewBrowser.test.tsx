import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDataset } from '../targetsApi';
import ReviewBrowser from './ReviewBrowser';

afterEach(cleanup);

function dataset(text: string): ReviewDataset {
  return {
    reviewCount: 1,
    reviews: [
      {
        id: text,
        reviewText: text,
        rating: 4,
        reviewerName: null,
        reviewedAt: null,
        reviewUrl: null,
      },
    ],
  };
}

function deferred() {
  let resolve!: (value: ReviewDataset) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<ReviewDataset>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('ReviewBrowser', () => {
  it('shows loading, then the persisted empty state', async () => {
    const request = deferred();
    const load = vi.fn(() => request.promise);
    render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading all reviews');
    expect(
      screen.queryByText('No reviews imported yet'),
    ).not.toBeInTheDocument();
    await act(async () => request.resolve({ reviews: [], reviewCount: 0 }));
    expect(screen.getByText('No reviews imported yet')).toBeInTheDocument();
    expect(screen.getByText('0 reviews')).toBeInTheDocument();
  });

  it('reports failures and retries without substituting preview data', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('Session expired.'))
      .mockResolvedValue(dataset('Recovered review'));
    render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Session expired.',
    );
    expect(
      screen.queryByText('No reviews imported yet'),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry loading reviews' }),
    );
    expect(await screen.findByText('Recovered review')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(['success', 'failure'])(
    'ignores a late %s after switching the active dataset',
    async (outcome) => {
      const oldRequest = deferred();
      const oldLoader = vi.fn<(signal: AbortSignal) => Promise<ReviewDataset>>(
        () => oldRequest.promise,
      );
      const newLoader = vi
        .fn()
        .mockResolvedValue(dataset('Current analysis review'));
      const { rerender } = render(
        <ReviewBrowser placeName="Old cafe" onLoadReviews={oldLoader} />,
      );
      const oldSignal = oldLoader.mock.calls[0][0];
      rerender(
        <ReviewBrowser placeName="New cafe" onLoadReviews={newLoader} />,
      );
      expect(oldSignal.aborted).toBe(true);
      expect(
        await screen.findByText('Current analysis review'),
      ).toBeInTheDocument();
      await act(async () => {
        if (outcome === 'success') oldRequest.resolve(dataset('Stale review'));
        else oldRequest.reject(new Error('Stale error'));
      });
      expect(screen.queryByText('Stale review')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText('Current analysis review')).toBeInTheDocument();
    },
  );

  it('hides old results while refreshing the same place and shows the new persisted data', async () => {
    const originalLoader = vi
      .fn()
      .mockResolvedValue(dataset('Original review'));
    const request = deferred();
    const refreshLoader = vi.fn(() => request.promise);
    const { rerender } = render(
      <ReviewBrowser placeName="Cafe" onLoadReviews={originalLoader} />,
    );
    await screen.findByText('Original review');
    rerender(<ReviewBrowser placeName="Cafe" onLoadReviews={refreshLoader} />);
    expect(screen.queryByText('Original review')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading all reviews');
    await act(async () => request.resolve(dataset('Updated review')));
    expect(screen.getByText('Updated review')).toBeInTheDocument();
  });

  it('aborts requests when the browser is unmounted', async () => {
    const request = deferred();
    let signal!: AbortSignal;
    const load = (value: AbortSignal) => {
      signal = value;
      return request.promise;
    };
    const { unmount } = render(
      <ReviewBrowser placeName="Cafe" onLoadReviews={load} />,
    );
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => request.resolve(dataset('Unmounted review')));
  });
});
