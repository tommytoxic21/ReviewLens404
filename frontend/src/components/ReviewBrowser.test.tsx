import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const click = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));

  it('keeps edits pending, applies all four bounds, cancels edits, and clears to the full dataset', async () => {
    const all = {
      reviewCount: 2,
      reviews: [
        ...dataset('Low review').reviews,
        ...dataset('Matching review').reviews,
      ],
    };
    const filtered = deferred();
    const load = vi
      .fn()
      .mockResolvedValueOnce(all)
      .mockImplementationOnce(() => filtered.promise)
      .mockResolvedValue(all);
    render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
    await screen.findByText('Low review');
    expect(screen.getByText('2 reviews')).toBeInTheDocument();
    change('Minimum rating', '4');
    change('Maximum rating', '5');
    change('Start date', '2026-01-01');
    change('End date', '2026-01-31');
    expect(screen.getByText('Unapplied changes')).toBeInTheDocument();
    expect(screen.getByText('Low review')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
    click('Apply');
    expect(load).toHaveBeenLastCalledWith(expect.any(AbortSignal), {
      minRating: 4,
      maxRating: 5,
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    expect(screen.getByText('Loading matching reviews…')).toBeInTheDocument();
    expect(screen.queryByText('Low review')).not.toBeInTheDocument();
    await act(async () => filtered.resolve(dataset('Matching review')));
    expect(screen.getByText('1 matching review')).toBeInTheDocument();
    expect(
      screen.getByText(
        /Active filters: rating ≥ 4 · rating ≤ 5 · from 2026-01-01 · through 2026-01-31/,
      ),
    ).toBeInTheDocument();
    change('Minimum rating', '1');
    change('Maximum rating', '2');
    change('Start date', '2026-02-01');
    change('End date', '2026-02-28');
    click('Cancel');
    expect(screen.getByLabelText('Minimum rating')).toHaveValue('4');
    expect(screen.getByLabelText('Maximum rating')).toHaveValue('5');
    expect(screen.getByLabelText('Start date')).toHaveValue('2026-01-01');
    expect(screen.getByLabelText('End date')).toHaveValue('2026-01-31');
    expect(screen.queryByText('Unapplied changes')).not.toBeInTheDocument();
    expect(screen.getByText('Matching review')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
    click('Clear Filters');
    await screen.findByText('Low review');
    expect(load).toHaveBeenLastCalledWith(expect.any(AbortSignal), {});
    expect(screen.getByText('2 reviews')).toBeInTheDocument();
    for (const label of [
      'Minimum rating',
      'Maximum rating',
      'Start date',
      'End date',
    ])
      expect(screen.getByLabelText(label)).toHaveValue('');
    expect(
      screen.getByText('All saved reviews · No active filters'),
    ).toBeInTheDocument();
  });

  it.each([
    [
      { 'Minimum rating': '5', 'Maximum rating': '2' },
      'Minimum rating must not exceed maximum rating.',
    ],
    [
      { 'Start date': '2026-02-02', 'End date': '2026-02-01' },
      'Start date must not be after end date.',
    ],
    [
      { 'Minimum rating': 'bad' },
      'Minimum rating must be a number from 1 to 5.',
    ],
    [{ 'Maximum rating': '6' }, 'Maximum rating must be a number from 1 to 5.'],
  ])(
    'blocks invalid pending values %j without replacing current results',
    async (values, message) => {
      const load = vi.fn().mockResolvedValue(dataset('Saved review'));
      render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
      await screen.findByText('Saved review');
      for (const [label, value] of Object.entries(values)) change(label, value);
      click('Apply');
      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(load).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Saved review')).toBeInTheDocument();
      click('Cancel');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    },
  );

  it('distinguishes no matches from an empty imported dataset and allows clearing', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(dataset('Saved review'))
      .mockResolvedValue({ reviews: [], reviewCount: 0 });
    render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
    await screen.findByText('Saved review');
    change('Maximum rating', '1');
    click('Apply');
    expect(
      await screen.findByText('No reviews match these filters'),
    ).toBeInTheDocument();
    expect(screen.getByText('0 matching reviews')).toBeInTheDocument();
    expect(
      screen.queryByText('No reviews imported yet'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    click('Clear Filters');
    expect(
      await screen.findByText('No reviews imported yet'),
    ).toBeInTheDocument();
  });

  it('uses the matching dataset for the first eight cards and incremental browsing, preserving sort on apply', async () => {
    const matches = Array.from({ length: 10 }, (_, index) => ({
      ...dataset(`Match ${index}`).reviews[0],
      rating: index === 9 ? 5 : 4,
      reviewedAt: `2026-01-${String(index + 1).padStart(2, '0')}`,
    }));
    const all = {
      reviews: [...dataset('Excluded review').reviews, ...matches],
      reviewCount: 11,
    };
    const load = vi
      .fn()
      .mockResolvedValueOnce(all)
      .mockResolvedValue({ reviews: matches, reviewCount: 10 });
    render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
    await screen.findByText('Match 9');
    change('Sort by', 'lowest');
    click('Show more reviews');
    expect(screen.getAllByRole('article')).toHaveLength(11);
    change('Minimum rating', '4');
    click('Apply');
    await screen.findByText('10 matching reviews');
    expect(screen.getAllByRole('article')).toHaveLength(8);
    expect(screen.queryByText('Excluded review')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Sort by')).toHaveValue('lowest');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Showing 8 of 10 matching reviews',
    );
    click('Show more reviews');
    expect(screen.getAllByRole('article')).toHaveLength(10);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Showing 10 of 10 matching reviews',
    );
    expect(
      screen.queryByRole('button', { name: 'Show more reviews' }),
    ).not.toBeInTheDocument();
    change('Sort by', 'highest');
    expect(screen.getAllByRole('article')).toHaveLength(8);
    expect(screen.getAllByRole('article')[0]).toHaveTextContent('Match 9');
    change('Sort by', 'oldest');
    expect(screen.getAllByRole('article')[0]).toHaveTextContent('Match 0');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each(['success', 'failure'])(
    'ignores a late filtered %s after newer filters are applied',
    async (outcome) => {
      const old = deferred();
      const load = vi
        .fn()
        .mockResolvedValueOnce(dataset('All reviews'))
        .mockImplementationOnce(() => old.promise)
        .mockResolvedValue(dataset('Current match'));
      render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
      await screen.findByText('All reviews');
      change('Minimum rating', '5');
      click('Apply');
      const signal = load.mock.calls[1][0] as AbortSignal;
      change('Minimum rating', '4');
      click('Apply');
      expect(signal.aborted).toBe(true);
      await screen.findByText('Current match');
      await act(async () => {
        if (outcome === 'success') old.resolve(dataset('Stale match'));
        else old.reject(new Error('Stale failure'));
      });
      expect(screen.queryByText('Stale match')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText('Current match')).toBeInTheDocument();
      expect(
        screen.getByText('Active filters: rating ≥ 4'),
      ).toBeInTheDocument();
    },
  );

  it('clears filters during a pending request and ignores its late response', async () => {
    const pending = deferred();
    const load = vi
      .fn()
      .mockResolvedValueOnce(dataset('Full dataset'))
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValue(dataset('Full dataset'));
    render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
    await screen.findByText('Full dataset');
    change('Minimum rating', '5');
    click('Apply');
    const signal = load.mock.calls[1][0] as AbortSignal;
    click('Clear Filters');
    await screen.findByText('Full dataset');
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(dataset('Stale match')));
    expect(screen.queryByText('Stale match')).not.toBeInTheDocument();
    expect(screen.getByText('Full dataset')).toBeInTheDocument();
  });

  it('retries the applied filters even when pending fields differ', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(dataset('All reviews'))
      .mockRejectedValueOnce('unexpected failure')
      .mockResolvedValue(dataset('Recovered match'));
    render(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
    await screen.findByText('All reviews');
    change('End date', '2026-01-31');
    click('Apply');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Unable to load reviews. Please try again.',
    );
    change('End date', '2026-02-28');
    click('Retry loading reviews');
    await screen.findByText('Recovered match');
    expect(load).toHaveBeenLastCalledWith(expect.any(AbortSignal), {
      endDate: '2026-01-31',
    });
  });

  it('suspends review requests while refreshing workspace data and reloads the same filters afterwards', async () => {
    const load = vi.fn().mockResolvedValue(dataset('Saved review'));
    const { rerender } = render(
      <ReviewBrowser placeName="Cafe" onLoadReviews={load} />,
    );
    await screen.findByText('Saved review');
    change('Minimum rating', '4');
    click('Apply');
    await screen.findByText('Saved review');
    rerender(<ReviewBrowser placeName="Cafe" onLoadReviews={load} suspended />);
    expect(screen.queryByText('Saved review')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    expect(load).toHaveBeenCalledTimes(2);
    rerender(<ReviewBrowser placeName="Cafe" onLoadReviews={load} />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(load).toHaveBeenLastCalledWith(expect.any(AbortSignal), {
      minRating: 4,
    });
    await screen.findByText('Saved review');
  });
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
