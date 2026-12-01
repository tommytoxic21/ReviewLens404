import type { QaResponse } from '../targetsApi';
import ReviewCard from './ReviewCard';
import './SupportingEvidence.css';

export default function SupportingEvidence({
  response,
  targetId,
}: {
  response: QaResponse;
  targetId?: string;
}) {
  if (response.status !== 'answered') return null;

  // Pre-S3-013 entries contain the entire prompt context, not selected support.
  // The added target identity distinguishes validated supporting evidence.
  const evidence = response.evidence?.filter(
    (review) =>
      review.analysisTargetId &&
      (!targetId || review.analysisTargetId === targetId),
  );
  if (!evidence?.length) return null;

  return (
    <section className="supporting-evidence" aria-label="Supporting Evidence">
      <h4>Supporting Evidence</h4>
      <p className="supporting-evidence__note">
        Representative excerpts from reviews used for this answer.
      </p>
      <div className="review-list__items">
        {evidence.map((review) => (
          <ReviewCard
            key={review.id}
            excerpt
            review={{
              id: review.id,
              reviewText: review.text,
              rating: review.rating,
              reviewedAt: review.reviewedAt,
              reviewerName: review.reviewerName ?? null,
              reviewUrl: review.reviewUrl ?? null,
            }}
          >
            <details className="supporting-evidence__identity">
              <summary>Review details</summary>
              <dl>
                <dt>Review ID</dt>
                <dd>{review.id}</dd>
                {review.sourceReviewId && (
                  <>
                    <dt>Source review ID</dt>
                    <dd>{review.sourceReviewId}</dd>
                  </>
                )}
              </dl>
            </details>
          </ReviewCard>
        ))}
      </div>
    </section>
  );
}
