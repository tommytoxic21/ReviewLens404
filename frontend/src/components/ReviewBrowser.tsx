import { useEffect, useState } from 'react';
import type { ReviewDataset } from '../targetsApi';
import ReviewsList from './ReviewsList';

interface ReviewBrowserProps {
  placeName: string;
  onLoadReviews: (signal: AbortSignal) => Promise<ReviewDataset>;
}

export default function ReviewBrowser({
  placeName,
  onLoadReviews,
}: ReviewBrowserProps) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    loader: ReviewBrowserProps['onLoadReviews'];
    attempt: number;
    dataset?: ReviewDataset;
    error?: string;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const dataset = await onLoadReviews(controller.signal);
        if (!controller.signal.aborted) {
          setResult({ loader: onLoadReviews, attempt, dataset });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({
            loader: onLoadReviews,
            attempt,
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
  }, [onLoadReviews, attempt]);

  // Hide the previous dataset immediately, including before effect cleanup.
  const current =
    result?.loader === onLoadReviews && result.attempt === attempt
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
    />
  );
}
