import { useEffect, useState } from 'react';
import type { QaHistoryEntry, QaResponse } from '../targetsApi';
import QaHistoryList from './QaHistoryList';
import SupportingEvidence from './SupportingEvidence';
import './ReviewQA.css';

interface ReviewQAProps {
  targetName: string;
  onAsk: (question: string) => Promise<QaResponse>;
  onLoadHistory?: () => Promise<QaHistoryEntry[]>;
  onClearHistory?: () => Promise<void>;
  canAsk?: boolean;
}

interface LatestResponse {
  question: string;
  response: QaResponse;
  previousIds: string[];
}

const suggestedQuestions = [
  'What do customers complain about most?',
  'What do customers like?',
  'How is the service?',
];

export default function ReviewQA({
  targetName,
  onAsk,
  onLoadHistory,
  onClearHistory,
  canAsk = true,
}: ReviewQAProps) {
  const [question, setQuestion] = useState('');
  const [latestResponse, setLatestResponse] = useState<LatestResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [history, setHistory] = useState<QaHistoryEntry[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(Boolean(onLoadHistory));
  const [historyError, setHistoryError] = useState('');
  const [historyVersion, setHistoryVersion] = useState(0);

  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState('');

  const busy = loading || historyLoading || clearing;

  const hasHistory = Boolean(history?.length || latestResponse);

  // The backend returns history oldest first.
  // Reverse a copy so that the newest questions appear first.
  const newestFirst = [...(history ?? [])].reverse();

  // Find the saved history entry corresponding to the latest answer.
  const latestHistoryEntry = latestResponse
    ? newestFirst.find(
        (entry) =>
          !latestResponse.previousIds.includes(entry.id) &&
          entry.question === latestResponse.question &&
          entry.response.answer === latestResponse.response.answer,
      )
    : undefined;

  useEffect(() => {
    if (!onLoadHistory) return;

    let cancelled = false;

    async function loadHistory() {
      try {
        const records = await onLoadHistory!();

        if (!cancelled) {
          setHistory(records);
          setHistoryError('');
        }
      } catch (err) {
        if (!cancelled) {
          setHistoryError(
            err instanceof Error ? err.message : 'Unable to load Q&A history.',
          );
        }
      } finally {
        if (!cancelled) {
          setHistoryLoading(false);
        }
      }
    }

    void loadHistory();

    return () => {
      cancelled = true;
    };
  }, [onLoadHistory, historyVersion]);

  function refreshHistory() {
    setHistoryLoading(true);
    setHistoryError('');
    setHistoryVersion((previous) => previous + 1);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const trimmedQuestion = question.trim();

    if (!trimmedQuestion || busy || !canAsk) return;

    const previousIds = history?.map((entry) => entry.id) ?? [];

    setLoading(true);
    setLatestResponse(null);
    setError('');
    setClearError('');

    try {
      const response = await onAsk(trimmedQuestion);

      // Display the answer immediately.
      setLatestResponse({
        question: trimmedQuestion,
        response,
        previousIds,
      });

      // Retrieve the updated saved history separately.
      if (onLoadHistory) {
        refreshHistory();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to answer your question. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleClearHistory() {
    if (!onClearHistory || busy || !hasHistory) return;

    const confirmed = window.confirm(
      `Permanently clear all Q&A history for "${targetName}"?\n\n` +
        'This will delete all saved questions and answers. ' +
        'Your imported reviews and saved analysis will not be affected.',
    );

    if (!confirmed) return;

    setClearing(true);
    setClearError('');

    try {
      await onClearHistory();

      setHistory([]);
      setLatestResponse(null);
      setError('');
      setHistoryError('');
    } catch (err) {
      setClearError(
        err instanceof Error
          ? err.message
          : 'Unable to clear Q&A history. Please try again.',
      );
    } finally {
      setClearing(false);
    }
  }

  return (
    <section
      className="panel review-qa"
      aria-labelledby={canAsk ? 'review-qa-title' : undefined}
      aria-label={canAsk ? undefined : 'ReviewLens unavailable'}
    >
      <div className="review-qa-heading">
        <span className="review-qa-emblem" aria-hidden="true">
          ✦
        </span>

        <div>
          <p className="eyebrow">AI REVIEW INTELLIGENCE</p>

          <h2 id="review-qa-title">Ask ReviewLens</h2>

          {canAsk ? (
            <p className="muted">
              Ask a question about reviews for {targetName}.
            </p>
          ) : (
            <>
              <p>No reviews have been ingested for {targetName}.</p>

              <p className="muted">
                Use <strong>Import reviews</strong> above to complete ingestion
                before asking ReviewLens questions.
              </p>
            </>
          )}
        </div>
      </div>

      {canAsk && (
        <>
          <div
            className="review-qa-suggestions"
            aria-label="Suggested questions"
          >
            {suggestedQuestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                className="review-qa-suggestion"
                onClick={() => setQuestion(suggestion)}
                disabled={busy}
              >
                {suggestion}
              </button>
            ))}
          </div>

          <form
            className="review-qa-form"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <label htmlFor="review-question">Your question</label>

            <textarea
              id="review-question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask anything about these imported reviews…"
              disabled={busy}
              rows={3}
              maxLength={500}
              required
            />

            <div className="review-qa-form-footer">
              <p className="review-qa-note">
                Answers are based only on this place's imported reviews.
              </p>

              <button
                className="button primary"
                type="submit"
                disabled={busy || !question.trim()}
              >
                {loading ? 'Analyzing reviews…' : 'Ask ReviewLens'}
              </button>
            </div>
          </form>
        </>
      )}

      {loading && (
        <p role="status" className="review-qa-loading">
          <span className="review-qa-spinner" aria-hidden="true" />
          Analyzing your reviews…
        </p>
      )}

      {error && (
        <div role="alert" className="alert error">
          {error}
        </div>
      )}

      {latestResponse && (
        <div
          id="review-qa-latest-answer"
          className="review-qa-response"
          role="region"
          aria-label="ReviewLens answer"
        >
          <div className="review-qa-response-heading">
            <span aria-hidden="true">✦</span>
            <h3>ReviewLens Response</h3>
          </div>

          <p className="review-qa-history-label">
            Your question: {latestResponse.question}
          </p>

          <p>{latestResponse.response.answer}</p>

          {latestResponse.response.status === 'insufficient_evidence' && (
            <span className="review-qa-history-label">
              Insufficient evidence
            </span>
          )}

          <span className="review-qa-history-label">
            Based on {latestResponse.response.reviewsUsed} of{' '}
            {latestResponse.response.totalReviews} reviews.
          </span>
          <SupportingEvidence
            response={latestHistoryEntry?.response ?? latestResponse.response}
          />
        </div>
      )}

      {historyLoading && (
        <p role="status" className="review-qa-loading">
          <span className="review-qa-spinner" aria-hidden="true" />
          Loading Q&A history…
        </p>
      )}

      {historyError && (
        <div role="alert" className="alert error">
          <p>{historyError}</p>

          <button
            type="button"
            className="button"
            onClick={refreshHistory}
            disabled={busy}
          >
            Retry history
          </button>
        </div>
      )}

      {clearing && (
        <p role="status" className="review-qa-loading">
          <span className="review-qa-spinner" aria-hidden="true" />
          Clearing Q&A history…
        </p>
      )}

      {clearError && (
        <div role="alert" className="alert error">
          {clearError}
        </div>
      )}

      {onLoadHistory && history !== null && (
        <QaHistoryList
          history={newestFirst}
          displayedAnswerId={latestHistoryEntry?.id}
          actions={
            onClearHistory && (
              <button
                type="button"
                className="button danger-outline"
                disabled={busy || !hasHistory}
                onClick={() => void handleClearHistory()}
              >
                {clearing ? 'Clearing…' : 'Clear History'}
              </button>
            )
          }
        />
      )}
    </section>
  );
}
