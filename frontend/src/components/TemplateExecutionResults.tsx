import type { TemplateExecution } from '../analysisTemplatesApi';
import SupportingEvidence from './SupportingEvidence';

export default function TemplateExecutionResults({
  execution,
  targetId,
  historical = false,
  saved = false,
}: {
  execution: TemplateExecution;
  targetId: string;
  historical?: boolean;
  saved?: boolean;
}) {
  return (
    <section
      className="template-execution__results"
      aria-label={
        historical ? 'Saved template execution' : 'Template execution results'
      }
    >
      <h3>{execution.template.name} — Results</h3>
      <p className="eyebrow">
        {historical
          ? 'Historical saved result'
          : saved
            ? 'Saved from this session'
            : 'New execution'}
      </p>
      <p>
        Executed{' '}
        <time dateTime={execution.completedAt}>
          {new Date(execution.completedAt).toLocaleString()}
        </time>
      </p>
      <p role="status">
        {execution.status === 'completed'
          ? 'Template run completed.'
          : execution.status === 'partial_failure'
            ? 'Some questions failed. Successful answers are shown below.'
            : 'All questions failed. You can run the template again.'}
      </p>
      <p className="hint">
        {historical || saved
          ? 'Historical snapshots are kept separately from ordinary Q&A history. Evidence may differ from the current review dataset.'
          : 'These results are not added to Q&A history. Save them to reopen later; navigating away clears this view.'}
      </p>
      <ol>
        {execution.results.map((result) => (
          <li className="template-execution__result" key={result.position}>
            <h4>{result.question}</h4>
            {result.status === 'failed' ? (
              <p role="alert" className="alert error">
                Question failed: {result.error.message}
              </p>
            ) : (
              <>
                {result.status === 'insufficient_evidence' && (
                  <p className="template-execution__status">
                    Insufficient evidence
                  </p>
                )}
                <p className="template-execution__answer">
                  {result.response.answer}
                </p>
                <p className="hint">
                  Based on {result.response.reviewsUsed} of{' '}
                  {result.response.totalReviews} saved reviews.
                </p>
                <SupportingEvidence
                  response={result.response}
                  targetId={targetId}
                  persisted={historical || saved}
                />
              </>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
