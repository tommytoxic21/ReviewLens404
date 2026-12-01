import { useEffect, useState } from 'react';
import type { ReviewDataset, ReviewFilters } from '../targetsApi';
import ReviewsList from './ReviewsList';
import ReviewFiltersForm from './ReviewFiltersForm';

interface ReviewBrowserProps {
  placeName: string;
  onLoadReviews: (
    signal: AbortSignal,
    filters: ReviewFilters,
  ) => Promise<ReviewDataset>;
  suspended?: boolean;
}

export default function ReviewBrowser({
  placeName,
  onLoadReviews,
  suspended = false,
}: ReviewBrowserProps) {
  const [attempt, setAttempt] = useState(0);
  const [applied, setApplied] = useState<ReviewFilters>({});
  const [result, setResult] = useState<{
    loader: ReviewBrowserProps['onLoadReviews'];
    attempt: number;
    filters: ReviewFilters;
    signal: AbortSignal;
    dataset?: ReviewDataset;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (suspended) return;
    const controller = new AbortController();
    const identity = {
      loader: onLoadReviews,
      attempt,
      filters: applied,
      signal: controller.signal,
    };
    async function load() {
      try {
        const dataset = await onLoadReviews(controller.signal, applied);
        if (!controller.signal.aborted) {
          setResult({ ...identity, dataset });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({
            ...identity,
            error:
              error instanceof Error
                ? error.message
                : 'Unable to load reviews. Please try again.',
          });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [onLoadReviews, attempt, applied, suspended]);

  // Hide the previous dataset immediately, including before effect cleanup.
  const current =
    !suspended &&
    result?.loader === onLoadReviews &&
    result.attempt === attempt &&
    result.filters === applied &&
    !result.signal.aborted
      ? result
      : null;

  return (
    <ReviewsList
      placeName={placeName}
      reviews={current?.dataset?.reviews ?? []}
      totalReviewCount={current?.dataset?.reviewCount}
      loading={!current}
      error={current?.error}
      onRetry={() => setAttempt((value) => value + 1)}
      filtersActive={Object.keys(applied).length > 0}
      filterControls={
        <ReviewFiltersForm
          applied={applied}
          onApply={setApplied}
          disabled={suspended}
        />
      }
    />
  );
}
