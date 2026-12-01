import { useState } from 'react';
import type { AnalysisTarget, SavedAnalysis } from '../targetsApi';
import './SavedPlaces.css';

type ExportFormat = 'csv' | 'markdown';

interface SavedPlacesProps {
  analyses: SavedAnalysis[];
  onOpen: (id: string) => void;
  onAdd: () => void;
  onDelete: (analysis: SavedAnalysis) => void;
  onRename: (analysis: SavedAnalysis, name: string) => Promise<boolean>;
  onSaveAs: (analysis: SavedAnalysis, name: string) => Promise<boolean>;
  onLoadAnalysisWorkspace?: (
    analysis: SavedAnalysis,
  ) => Promise<AnalysisTarget>;
  deletingId?: string | null;
}

function sourceLabel(reference: string): string {
  try {
    const host = new URL(reference).hostname.replace(/^www\./, '');
    return host || 'Saved Google Maps URL';
  } catch {
    return 'Saved Google Maps URL';
  }
}

function csvValue(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function markdownValue(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function downloadAnalysis(
  analysis: SavedAnalysis,
  format: ExportFormat,
  workspace: AnalysisTarget,
): void {
  const isCsv = format === 'csv';
  const reviews = workspace.reviews ?? [];
  const content = isCsv
    ? [
        [
          'Rating',
          'Review text',
          'Review date',
          'Reviewer/display name',
          'Source review identifier',
          'Source URL',
        ]
          .map(csvValue)
          .join(','),
        ...reviews.map((review) =>
          [
            String(review.rating),
            review.reviewText,
            review.reviewedAt ?? review.createdAt ?? '',
            review.reviewerName?.trim() || 'Google Maps reviewer',
            review.id ?? '',
            review.reviewUrl ?? '',
          ]
            .map(csvValue)
            .join(','),
        ),
      ].join('\r\n')
    : [
        `# ${markdownValue(analysis.name)}`,
        '',
        '## Source information',
        '',
        `- Place: ${markdownValue(workspace.name)}`,
        `- Platform: ${markdownValue(workspace.platform)}`,
        `- Source URL: ${markdownValue(analysis.sourceReference)}`,
        `- Analysis ID: ${markdownValue(analysis.id)}`,
        `- Target ID: ${markdownValue(analysis.analysisTargetId)}`,
        '',
        '## Ingestion summary',
        '',
        `- Status: ${markdownValue(workspace.ingestionStatus ?? 'Not started')}`,
        `- Reviews: ${workspace.reviewCount ?? reviews.length}`,
        `- Average rating: ${
          workspace.averageRating == null
            ? 'Not available'
            : `${workspace.averageRating.toFixed(1)} / 5`
        }`,
        `- Rejected reviews: ${workspace.rejectedCount ?? 0}`,
        ...(workspace.ingestionError
          ? [`- Ingestion error: ${markdownValue(workspace.ingestionError)}`]
          : []),
        '',
      ].join('\n');
  const safeName =
    analysis.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim() ||
    'saved-analysis';
  const blob = new Blob([content], {
    type: isCsv ? 'text/csv;charset=utf-8' : 'text/markdown;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeName}${isCsv ? '-reviews-' : '-analysis-'}${new Date().toISOString().replace(/[:.]/g, '-')}${isCsv ? '.csv' : '.md'}`;
  link.click();
  URL.revokeObjectURL(url);
}

export default function SavedPlaces({
  analyses,
  onOpen,
  onAdd,
  onDelete,
  onRename,
  onSaveAs,
  onLoadAnalysisWorkspace,
  deletingId = null,
}: SavedPlacesProps) {
  const [query, setQuery] = useState('');
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameError, setRenameError] = useState('');
  const [saveAsId, setSaveAsId] = useState<string | null>(null);
  const [saveAsName, setSaveAsName] = useState('');
  const [savingAsId, setSavingAsId] = useState<string | null>(null);
  const [saveAsError, setSaveAsError] = useState('');
  const [exportMenuId, setExportMenuId] = useState<string | null>(null);
  const [exportError, setExportError] = useState('');
  const [exportingId, setExportingId] = useState<string | null>(null);
  const filtered = analyses.filter((analysis) =>
    `${analysis.name} ${analysis.sourceReference}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );

  const exportAnalysis = async (
    analysis: SavedAnalysis,
    format: ExportFormat,
  ) => {
    setExportMenuId(null);
    setExportError('');
    if (!onLoadAnalysisWorkspace) {
      setExportError('Analysis export is unavailable.');
      return;
    }

    setExportingId(analysis.id);
    try {
      const workspace = await onLoadAnalysisWorkspace(analysis);
      downloadAnalysis(analysis, format, workspace);
    } catch (error) {
      setExportError(
        error instanceof Error
          ? `Could not export analysis: ${error.message}`
          : 'Could not export analysis.',
      );
    } finally {
      setExportingId(null);
    }
  };

  return (
    <section className="saved-places" aria-label="Saved analyses">
      <header className="saved-places__header">
        <div>
          <p className="eyebrow">YOUR COLLECTION</p>
          <h2>Saved Analyses</h2>
          <p className="muted">
            Open a saved analysis to explore its reviews and ask ReviewLens.
          </p>
        </div>
        <span className="saved-places__total">
          {analyses.length} {analyses.length === 1 ? 'analysis' : 'analyses'}{' '}
          saved
        </span>
      </header>

      {analyses.length === 0 ? (
        <div className="saved-places__empty">
          <div className="saved-places__empty-icon" aria-hidden="true">
            ✦
          </div>
          <h3>Your collection starts here</h3>
          <p>
            Save a business from Google Maps to start exploring its reviews.
          </p>
          <button type="button" className="button primary" onClick={onAdd}>
            + Add your first place
          </button>
        </div>
      ) : (
        <>
          <div className="saved-places__toolbar">
            <div className="saved-places__search">
              <label
                className="saved-places__sr-only"
                htmlFor="saved-places-search"
              >
                Search saved places
              </label>
              <span className="saved-places__search-icon" aria-hidden="true">
                ⌕
              </span>
              <input
                id="saved-places-search"
                type="search"
                placeholder="Search your saved places..."
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div
              className="saved-places__view-switch"
              role="group"
              aria-label="Display layout"
            >
              <button
                type="button"
                aria-label="Card view"
                aria-pressed={layout === 'grid'}
                onClick={() => setLayout('grid')}
              >
                ▦
              </button>
              <button
                type="button"
                aria-label="List view"
                aria-pressed={layout === 'list'}
                onClick={() => setLayout('list')}
              >
                ☰
              </button>
            </div>
          </div>
          <p className="saved-places__results" role="status">
            Showing {filtered.length} of {analyses.length}{' '}
            {analyses.length === 1 ? 'analysis' : 'analyses'}
          </p>
          {exportError && (
            <p className="saved-place-card__export-error" role="alert">
              {exportError}
            </p>
          )}
          {filtered.length === 0 ? (
            <div className="saved-places__no-results">
              <h3>No matching places</h3>
              <p>Try a different business name or search term.</p>
              <button
                type="button"
                className="button secondary"
                onClick={() => setQuery('')}
              >
                Clear search
              </button>
            </div>
          ) : (
            <div
              className={`saved-places__items saved-places__items--${layout}`}
            >
              {filtered.map((analysis, index) => (
                <div key={analysis.id} className="saved-place-card">
                  <button
                    type="button"
                    className="saved-place-card__open"
                    aria-label={`Open ${analysis.name} dashboard`}
                    onClick={() => onOpen(analysis.id)}
                    disabled={deletingId !== null}
                  >
                    <span className="saved-place-card__heading">
                      <span
                        className={`saved-place-card__avatar saved-place-card__avatar--${index % 4}`}
                        aria-hidden="true"
                      >
                        {analysis.name.trim().charAt(0).toUpperCase() || 'A'}
                      </span>
                      <span className="saved-place-card__name-group">
                        <strong className="saved-place-card__name">
                          {analysis.name}
                        </strong>
                        <span className="saved-place-card__platform">
                          Google Maps
                        </span>
                      </span>
                    </span>
                    <span className="saved-place-card__source">
                      <span className="saved-place-card__source-label">
                        REVIEW SOURCE
                      </span>
                      <span
                        className="saved-place-card__source-value"
                        title={analysis.sourceReference}
                      >
                        {sourceLabel(analysis.sourceReference)}
                      </span>
                    </span>
                    <span className="saved-place-card__footer">
                      <span>Open dashboard</span>
                      <span
                        className="saved-place-card__arrow"
                        aria-hidden="true"
                      >
                        →
                      </span>
                    </span>
                  </button>
                  {editingId === analysis.id ? (
                    <form
                      className="saved-place-card__rename"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const trimmedName = renameName.trim();
                        if (!trimmedName) {
                          setRenameError('Analysis name cannot be empty.');
                          return;
                        }
                        if (trimmedName.length > 200) {
                          setRenameError(
                            'Analysis name must not exceed 200 characters.',
                          );
                          return;
                        }
                        setRenamingId(analysis.id);
                        setRenameError('');
                        try {
                          if (await onRename(analysis, trimmedName)) {
                            setEditingId(null);
                            setRenameName('');
                          }
                        } finally {
                          setRenamingId(null);
                        }
                      }}
                    >
                      <label htmlFor={`rename-analysis-${analysis.id}`}>
                        Analysis name
                      </label>
                      <input
                        id={`rename-analysis-${analysis.id}`}
                        value={renameName}
                        maxLength={200}
                        onChange={(event) => setRenameName(event.target.value)}
                        disabled={renamingId !== null}
                      />
                      {renameError && (
                        <span
                          className="saved-place-card__rename-error"
                          role="alert"
                        >
                          {renameError}
                        </span>
                      )}
                      <span className="saved-place-card__rename-actions">
                        <button
                          type="button"
                          className="saved-place-card__rename-cancel"
                          onClick={() => {
                            setEditingId(null);
                            setRenameError('');
                          }}
                          disabled={renamingId !== null}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="saved-place-card__rename-save"
                          disabled={renamingId !== null}
                        >
                          {renamingId === analysis.id ? 'Saving…' : 'Save name'}
                        </button>
                      </span>
                    </form>
                  ) : (
                    <button
                      type="button"
                      className="saved-place-card__rename-button"
                      aria-label={`Rename ${analysis.name}`}
                      onClick={() => {
                        setEditingId(analysis.id);
                        setRenameName(analysis.name);
                        setRenameError('');
                      }}
                      disabled={deletingId !== null || renamingId !== null}
                    >
                      Rename
                    </button>
                  )}
                  {saveAsId === analysis.id ? (
                    <form
                      className="saved-place-card__rename"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const trimmedName = saveAsName.trim();
                        if (!trimmedName) {
                          setSaveAsError('Analysis name cannot be empty.');
                          return;
                        }
                        if (trimmedName.length > 200) {
                          setSaveAsError(
                            'Analysis name must not exceed 200 characters.',
                          );
                          return;
                        }
                        setSavingAsId(analysis.id);
                        setSaveAsError('');
                        try {
                          if (await onSaveAs(analysis, trimmedName)) {
                            setSaveAsId(null);
                            setSaveAsName('');
                          }
                        } finally {
                          setSavingAsId(null);
                        }
                      }}
                    >
                      <label htmlFor={`save-as-analysis-${analysis.id}`}>
                        Copy name
                      </label>
                      <input
                        id={`save-as-analysis-${analysis.id}`}
                        value={saveAsName}
                        maxLength={200}
                        onChange={(event) => setSaveAsName(event.target.value)}
                        disabled={savingAsId !== null}
                      />
                      {saveAsError && (
                        <span
                          className="saved-place-card__rename-error"
                          role="alert"
                        >
                          {saveAsError}
                        </span>
                      )}
                      <span className="saved-place-card__rename-actions">
                        <button
                          type="button"
                          className="saved-place-card__rename-cancel"
                          onClick={() => {
                            setSaveAsId(null);
                            setSaveAsError('');
                          }}
                          disabled={savingAsId !== null}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="saved-place-card__rename-save"
                          disabled={savingAsId !== null}
                        >
                          {savingAsId === analysis.id
                            ? 'Saving copy…'
                            : 'Save copy'}
                        </button>
                      </span>
                    </form>
                  ) : (
                    <button
                      type="button"
                      className="saved-place-card__rename-button"
                      aria-label={`Save As ${analysis.name}`}
                      onClick={() => {
                        setSaveAsId(analysis.id);
                        setSaveAsName(`${analysis.name.slice(0, 195)} copy`);
                        setSaveAsError('');
                      }}
                      disabled={
                        deletingId !== null ||
                        renamingId !== null ||
                        savingAsId !== null
                      }
                    >
                      Save As
                    </button>
                  )}
                  <div className="saved-place-card__export">
                    <button
                      type="button"
                      className="saved-place-card__export-button"
                      aria-label={`Export ${analysis.name}`}
                      aria-haspopup="menu"
                      aria-expanded={exportMenuId === analysis.id}
                      onClick={() =>
                        setExportMenuId((openId) =>
                          openId === analysis.id ? null : analysis.id,
                        )
                      }
                      disabled={
                        deletingId !== null ||
                        renamingId !== null ||
                        savingAsId !== null ||
                        exportingId !== null
                      }
                    >
                      Export
                    </button>
                    {exportMenuId === analysis.id && (
                      <div
                        className="saved-place-card__export-menu"
                        role="menu"
                        aria-label={`Export ${analysis.name} as`}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void exportAnalysis(analysis, 'csv')}
                          disabled={exportingId !== null}
                        >
                          CSV
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() =>
                            void exportAnalysis(analysis, 'markdown')
                          }
                        >
                          Markdown
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="saved-place-card__delete"
                    aria-label={`Delete ${analysis.name}`}
                    onClick={() => onDelete(analysis)}
                    disabled={deletingId !== null}
                  >
                    {deletingId === analysis.analysisTargetId
                      ? 'Deleting…'
                      : 'Delete place'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
