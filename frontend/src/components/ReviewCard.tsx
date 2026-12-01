import type { ReactNode } from 'react';
import type { Review } from '../targetsApi';
import './ReviewsList.css';

function formatDate(date: string | null): string | null {
  if (!date) return null;
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export default function ReviewCard({
  review,
  excerpt = false,
  children,
}: {
  review: Review;
  excerpt?: boolean;
  children?: ReactNode;
}) {
  const shownDate = formatDate(review.reviewedAt);
  const rounded = Math.max(0, Math.min(5, Math.round(review.rating)));
  return (
    <article className="review-list__item">
      <div className="review-list__avatar" aria-hidden="true">
        {(review.reviewerName?.trim().charAt(0) || 'R').toUpperCase()}
      </div>
      <div className="review-list__content">
        <div className="review-list__byline">
          <strong>
            {review.reviewerName?.trim() || 'Reviewer name unavailable'}
          </strong>
          {shownDate &&
            (Number.isNaN(Date.parse(review.reviewedAt!)) ? (
              <span className="review-list__date">{shownDate}</span>
            ) : (
              <time dateTime={review.reviewedAt!}>{shownDate}</time>
            ))}
        </div>
        <div
          className="review-list__stars"
          aria-label={`${review.rating} out of 5 stars`}
          role="img"
        >
          <span aria-hidden="true">
            {'★'.repeat(rounded)}
            {'☆'.repeat(5 - rounded)}
          </span>
          <span className="review-list__rating-number" aria-hidden="true">
            {review.rating}/5
          </span>
        </div>
        {excerpt ? (
          <blockquote className="review-list__text">
            {review.reviewText}
          </blockquote>
        ) : (
          <p className="review-list__text">{review.reviewText}</p>
        )}
        {review.reviewUrl && /^https:\/\//i.test(review.reviewUrl) && (
          <a
            className="review-list__source-link"
            href={review.reviewUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            View original review <span aria-hidden="true">↗</span>
          </a>
        )}
        {children}
      </div>
    </article>
  );
}
