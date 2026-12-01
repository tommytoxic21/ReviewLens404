import { useId, useState } from 'react';
import type { ReviewFilters } from '../targetsApi';
import { toFilterDraft, validateReviewFilters } from '../reviewFilters';

interface ReviewFiltersFormProps {
  applied: ReviewFilters;
  onApply: (filters: ReviewFilters) => void;
  disabled: boolean;
}

export default function ReviewFiltersForm({
  applied,
  onApply,
  disabled,
}: ReviewFiltersFormProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => toFilterDraft(applied));
  const [error, setError] = useState('');
  const pending =
    JSON.stringify(draft) !== JSON.stringify(toFilterDraft(applied));
  const active = Object.keys(applied).length > 0;

  return (
    <form
      className="review-filters"
      aria-label="Filter reviews"
      onSubmit={(event) => {
        event.preventDefault();
        const result = validateReviewFilters(draft);
        if (result.error !== undefined) {
          setError(result.error);
          return;
        }
        setError('');
        setDraft(toFilterDraft(result.filters));
        onApply(result.filters);
      }}
    >
      <fieldset disabled={disabled} aria-describedby={`${id}-hint`}>
        <legend>Filter reviews</legend>
        <div className="review-filters__fields">
          {(
            [
              ['minRating', 'Minimum rating', 'text'],
              ['maxRating', 'Maximum rating', 'text'],
              ['startDate', 'Start date', 'date'],
              ['endDate', 'End date', 'date'],
            ] as const
          ).map(([name, label, type]) => (
            <div className="review-list__field" key={name}>
              <label htmlFor={`${id}-${name}`}>{label}</label>
              <input
                id={`${id}-${name}`}
                type={type}
                inputMode={type === 'text' ? 'decimal' : undefined}
                placeholder={type === 'text' ? 'Any (1–5)' : undefined}
                min={type === 'date' ? '0001-01-01' : undefined}
                max={type === 'date' ? '9999-12-31' : undefined}
                value={draft[name]}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(event) => {
                  setDraft({ ...draft, [name]: event.target.value });
                  setError('');
                }}
              />
            </div>
          ))}
        </div>
        <p id={`${id}-hint`} className="hint">
          Leave fields blank for any rating or date. Dates include both boundary
          days (UTC); reviews without a usable source date are excluded when
          dates are applied.
        </p>
        {error && (
          <p id={`${id}-error`} className="review-filters__error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="button primary" type="submit">
            Apply
          </button>
          <button
            className="button secondary"
            type="button"
            disabled={!pending && !error}
            onClick={() => {
              setDraft(toFilterDraft(applied));
              setError('');
            }}
          >
            Cancel
          </button>
          <button
            className="button secondary"
            type="button"
            disabled={!active && !pending && !error}
            onClick={() => {
              setDraft(toFilterDraft({}));
              setError('');
              onApply({});
            }}
          >
            Clear Filters
          </button>
          {pending && <span className="hint">Unapplied changes</span>}
        </div>
      </fieldset>
      <p className="review-filters__summary" aria-live="polite">
        {active
          ? `Active filters: ${[
              applied.minRating !== undefined &&
                `rating ≥ ${applied.minRating}`,
              applied.maxRating !== undefined &&
                `rating ≤ ${applied.maxRating}`,
              applied.startDate && `from ${applied.startDate}`,
              applied.endDate && `through ${applied.endDate}`,
            ]
              .filter(Boolean)
              .join(' · ')}`
          : 'All saved reviews · No active filters'}
      </p>
    </form>
  );
}
