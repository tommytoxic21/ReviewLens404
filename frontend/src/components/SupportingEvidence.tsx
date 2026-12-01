import type { QaResponse, ReviewEvidence } from '../targetsApi';
import ReviewCard from './ReviewCard';
import './SupportingEvidence.css';

function EvidenceCard({
  review,
  excerpt = true,
}: {
  review: ReviewEvidence;
  excerpt?: boolean;
}) {
  return (
    <ReviewCard
      excerpt={excerpt}
      review={{
        id: review.id,
        reviewText: review.text,
        rating: review.rating,
        reviewedAt: review.reviewedAt,
        reviewerName: review.reviewerName ?? null,
        reviewUrl: review.reviewUrl ?? null,
      }}
    >
      {review.availability && (
        <p className="supporting-evidence__availability">
          {review.availability === 'unavailable'
            ? 'No longer in the current dataset. Saved version shown.'
            : 'Changed since this answer. Saved version shown.'}
        </p>
      )}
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
  );
}

export default function SupportingEvidence({
  response,
  targetId,
  persisted = true,
}: {
  response: QaResponse;
  targetId?: string;
  persisted?: boolean;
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
  const supportingReviews = response.supportingReviews?.filter(
    (review) =>
      review.analysisTargetId &&
      (!targetId || review.analysisTargetId === targetId),
  );

  return (
    <section className="supporting-evidence" aria-label="Supporting Evidence">
      <h4>Supporting Evidence</h4>
      <p className="supporting-evidence__note">
        {persisted
          ? 'Representative excerpts saved with this answer.'
          : 'Representative excerpts supporting this answer.'}
      </p>
      <div className="review-list__items">
        {evidence.map((review) => (
          <EvidenceCard key={review.id} review={review} />
        ))}
      </div>
      {supportingReviews && supportingReviews.length > evidence.length && (
        <details className="supporting-reviews">
          <summary>
            View Supporting Reviews ({supportingReviews.length})
          </summary>
          <p className="supporting-evidence__note">
            Reviews selected as relevant to this answer, including the
            representative evidence above. This is not the complete review
            dataset or an exhaustive search.{' '}
            {persisted
              ? 'Full review text and metadata are saved versions from answer time; availability is checked when history is loaded.'
              : 'Full review text and metadata are from this run and have not been saved as execution results.'}
          </p>
          <div
            className="review-list__items"
            role="region"
            aria-label={
              persisted
                ? 'Saved supporting reviews'
                : 'Supporting reviews from this run'
            }
            tabIndex={0}
          >
            {supportingReviews.map((review) => (
              <EvidenceCard key={review.id} review={review} excerpt={false} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
