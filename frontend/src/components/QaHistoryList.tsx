import type { ReactNode } from 'react';
import type { QaHistoryEntry } from '../targetsApi';
import SupportingEvidence from './SupportingEvidence';

interface QaHistoryListProps {
  history: QaHistoryEntry[];
  actions?: ReactNode;
  displayedAnswerId?: string;
}

export default function QaHistoryList({
  history,
  actions,
  displayedAnswerId,
}: QaHistoryListProps) {
  return (
    <section className="review-qa-history" aria-label="Q&A history">
      <div className="review-qa-history-header">
        <h3>Q&A History</h3>
        {actions}
      </div>

      {history.length === 0 ? (
        <p className="muted">No saved questions yet.</p>
      ) : (
        <ol className="review-qa-history-list">
          {history.map((entry) => (
            <li key={entry.id} className="review-qa-history-entry">
              <div className="review-qa-history-question">
                <span className="review-qa-history-label">Your question</span>

                <h4>{entry.question}</h4>

                <time dateTime={entry.createdAt}>
                  {new Date(entry.createdAt).toLocaleString()}
                </time>
              </div>

              {entry.id === displayedAnswerId ? (
                <p className="muted">
                  <a href="#review-qa-latest-answer">
                    Latest response displayed above.
                  </a>
                </p>
              ) : (
                <div className="review-qa-response">
                  <div className="review-qa-response-heading">
                    <span aria-hidden="true">✦</span>
                    <h3>ReviewLens Response</h3>
                  </div>

                  <p>{entry.response.answer}</p>

                  {entry.response.status === 'insufficient_evidence' && (
                    <span className="review-qa-history-label">
                      Insufficient evidence
                    </span>
                  )}

                  <span className="review-qa-history-label">
                    Based on {entry.response.reviewsUsed} of{' '}
                    {entry.response.totalReviews} reviews.
                  </span>
                  <SupportingEvidence
                    response={entry.response}
                    targetId={entry.analysisTargetId}
                  />
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
