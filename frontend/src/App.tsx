import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  SignedIn,
  SignedOut,
  SignInButton,
  UserButton,
  useAuth,
} from '@clerk/clerk-react';
import { targetsApi } from './targetsApi';
import type {
  AnalysisTarget,
  ReviewFilters,
  SavedAnalysis,
} from './targetsApi';
import SavedPlaces from './components/SavedPlaces';
import { downloadAnalysis } from './analysisExport';
import type { ExportFormat } from './analysisExport';
import ReviewBrowser from './components/ReviewBrowser';
import './App.css';
import ReviewQA from './components/ReviewQA';
import AnalysisTemplates from './components/AnalysisTemplates';
import TemplateExecutionPanel from './components/TemplateExecutionPanel';

function Workspace() {
  const { getToken } = useAuth();
  const [targets, setTargets] = useState<AnalysisTarget[]>([]);
  const [analyses, setAnalyses] = useState<SavedAnalysis[]>([]);
  const [active, setActive] = useState<AnalysisTarget | null>(null);
  const [name, setName] = useState('');
  const [sourceReference, setSourceReference] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [dashboardExportOpen, setDashboardExportOpen] = useState(false);
  const [dashboardExporting, setDashboardExporting] = useState(false);
  const targetRequestId = useRef(0);
  const activeRef = useRef(active);
  useLayoutEffect(() => {
    activeRef.current = active;
  }, [active]);

  const activePath = useCallback(() => {
    const current = activeRef.current;
    if (!current) return '/';
    return current.analysisId
      ? `/analyses/${encodeURIComponent(current.analysisId)}`
      : `/targets/${encodeURIComponent(current.id)}`;
  }, []);

  const token = useCallback(async () => {
    const value = await getToken();
    if (!value)
      throw new Error('Your session has expired. Please sign in again.');
    return value;
  }, [getToken]);

  // A new workspace object also means the persisted dataset was refreshed.
  const loadReviews = useCallback(
    async (signal: AbortSignal, filters: ReviewFilters) => {
      if (!active) throw new Error('Select an analysis to browse reviews.');
      const sessionToken = await token();
      signal.throwIfAborted();
      return targetsApi.listReviews(sessionToken, active.id, signal, filters);
    },
    [active, token],
  );

  const loadQaHistory = useCallback(async () => {
    if (!active) return [];

    return targetsApi.listQaHistory(await token(), active.id);
  }, [active, token]);

  const openTarget = useCallback(
    async (id: string, fallbackPath?: string) => {
      const requestId = ++targetRequestId.current;
      setError('');
      setLoading(true);
      try {
        const result = await targetsApi.get(await token(), id);
        if (requestId === targetRequestId.current) setActive(result);
      } catch (err) {
        if (requestId === targetRequestId.current) {
          if (fallbackPath) window.history.replaceState({}, '', fallbackPath);
          setError(
            err instanceof Error ? err.message : 'Unable to open this place.',
          );
        }
      } finally {
        if (requestId === targetRequestId.current) setLoading(false);
      }
    },
    [token],
  );

  const openAnalysis = useCallback(
    async (id: string, fallbackPath?: string) => {
      const requestId = ++targetRequestId.current;
      setError('');
      setLoading(true);
      try {
        const result = await targetsApi.getAnalysis(await token(), id);
        if (requestId === targetRequestId.current) setActive(result);
      } catch (err) {
        if (requestId === targetRequestId.current) {
          if (fallbackPath) window.history.replaceState({}, '', fallbackPath);
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to open this analysis.',
          );
        }
      } finally {
        if (requestId === targetRequestId.current) setLoading(false);
      }
    },
    [token],
  );

  const refresh = useCallback(async () => {
    const requestId = ++targetRequestId.current;
    setLoading(true);
    setError('');
    try {
      const sessionToken = await token();
      const [results, savedAnalyses] = await Promise.all([
        targetsApi.list(sessionToken),
        targetsApi.listSavedAnalyses(sessionToken),
      ]);
      if (requestId !== targetRequestId.current) return;
      setTargets(results);
      setAnalyses(savedAnalyses);
      const analysisId = decodeURIComponent(
        window.location.pathname.match(/^\/analyses\/([^/]+)$/)?.[1] ?? '',
      );
      const targetId = decodeURIComponent(
        window.location.pathname.match(/^\/targets\/([^/]+)$/)?.[1] ?? '',
      );
      if (analysisId) await openAnalysis(analysisId, activePath());
      else if (targetId) await openTarget(targetId, activePath());
      else {
        setActive(null);
        setLoading(false);
      }
    } catch (err) {
      if (requestId === targetRequestId.current) {
        if (activeRef.current) {
          window.history.replaceState({}, '', activePath());
        }
        setError(
          err instanceof Error ? err.message : 'Unable to load your places.',
        );
      }
    } finally {
      if (requestId === targetRequestId.current) setLoading(false);
    }
  }, [token, openTarget, openAnalysis, activePath]);

  useEffect(() => {
    let cancelled = false;
    const requestId = ++targetRequestId.current;
    const requestTracker = targetRequestId;

    async function loadTargets() {
      try {
        const sessionToken = await token();
        const [results, savedAnalyses] = await Promise.all([
          targetsApi.list(sessionToken),
          targetsApi.listSavedAnalyses(sessionToken),
        ]);

        if (cancelled || requestId !== targetRequestId.current) return;

        setTargets(results);
        setAnalyses(savedAnalyses);

        const analysisId = decodeURIComponent(
          window.location.pathname.match(/^\/analyses\/([^/]+)$/)?.[1] ?? '',
        );
        const targetId = decodeURIComponent(
          window.location.pathname.match(/^\/targets\/([^/]+)$/)?.[1] ?? '',
        );

        if (analysisId) {
          await openAnalysis(analysisId);
        } else if (targetId) {
          await openTarget(targetId);
        } else {
          setActive(null);
        }
      } catch (err) {
        if (!cancelled && requestId === targetRequestId.current) {
          setError(
            err instanceof Error ? err.message : 'Unable to load your places.',
          );
        }
      } finally {
        if (!cancelled && requestId === targetRequestId.current) {
          setLoading(false);
        }
      }
    }

    void loadTargets();

    return () => {
      cancelled = true;
      ++requestTracker.current;
    };
  }, [token, openTarget, openAnalysis]);
  useEffect(() => {
    const onPopState = () => {
      void refresh();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [refresh]);

  const navigate = (id?: string) => {
    window.history.pushState(
      {},
      '',
      id ? `/targets/${encodeURIComponent(id)}` : '/',
    );
    setNotice('');
    setShowForm(false);
    setDashboardExportOpen(false);
    if (id) void openTarget(id);
    else {
      ++targetRequestId.current;
      setActive(null);
      setError('');
      setLoading(false);
    }
  };

  const navigateToAnalysis = (analysisId: string) => {
    const previousPath = activePath();
    window.history.pushState(
      {},
      '',
      `/analyses/${encodeURIComponent(analysisId)}`,
    );
    setNotice('');
    setShowForm(false);
    setDashboardExportOpen(false);
    void openAnalysis(analysisId, previousPath);
  };

  const exportDashboard = async (format: ExportFormat) => {
    if (!active || dashboardExporting) return;

    setDashboardExportOpen(false);
    setDashboardExporting(true);
    setError('');
    try {
      const analysis: SavedAnalysis = {
        id: active.analysisId ?? active.id,
        name: active.analysisName ?? active.name,
        sourceReference: active.sourceReference,
        analysisTargetId: active.id,
      };
      const workspace =
        format === 'csv'
          ? {
              ...active,
              ...(await targetsApi.listReviews(await token(), active.id)),
            }
          : active;
      const qaHistory = format === 'markdown' ? await loadQaHistory() : [];
      downloadAnalysis(analysis, format, workspace, qaHistory);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not export analysis: ${err.message}`
          : 'Could not export analysis.',
      );
    } finally {
      setDashboardExporting(false);
    }
  };

  const create = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setNotice('');
    if (!sourceReference.trim()) {
      setError('Enter a Google Maps reference.');
      return;
    }
    if (name.length > 0 && !name.trim()) {
      setError('Analysis name cannot be empty.');
      return;
    }
    let suggestedName = 'Google Maps Analysis';
    let entityName = 'Google Maps place';
    try {
      const sourceUrl = new URL(sourceReference.trim());
      const placeSlug = sourceUrl.pathname.match(/\/maps\/place\/([^/]+)/)?.[1];
      if (placeSlug) {
        const detectedName = decodeURIComponent(placeSlug)
          .replace(/\+/g, ' ')
          .replace(/[-_]+/g, ' ')
          .trim();
        if (detectedName) {
          suggestedName = detectedName;
          entityName = detectedName;
        }
      }
    } catch {
      setError('Enter a valid Google Maps URL.');
      return;
    }
    const analysisName = name.trim() || suggestedName;
    setSaving(true);
    try {
      const created = await targetsApi.create(await token(), {
        name: analysisName,
        entityName,
        platform: 'google_maps',
        sourceReference: sourceReference.trim(),
      });
      setTargets((current) => [created.target, ...current]);
      setAnalyses((current) => [created.analysis, ...current]);
      setName('');
      setSourceReference('');
      setShowForm(false);
      navigateToAnalysis(created.analysis.id);
      setNotice('Place saved successfully.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not save this place.',
      );
    } finally {
      setSaving(false);
    }
  };

  const deletePlace = async (target: AnalysisTarget) => {
    if (deletingId !== null || processing) return;

    const confirmed = window.confirm(
      `Permanently delete "${target.name}"?\n\nThis will also delete its imported reviews and ingestion history. This cannot be undone.`,
    );
    if (!confirmed) return;

    setDeletingId(target.id);
    setError('');
    setNotice('');
    try {
      await targetsApi.remove(await token(), target.id);
      setTargets((current) => current.filter((item) => item.id !== target.id));
      setAnalyses((current) =>
        current.filter((item) => item.analysisTargetId !== target.id),
      );

      if (
        window.location.pathname ===
          `/targets/${encodeURIComponent(target.id)}` ||
        (target.analysisId &&
          window.location.pathname ===
            `/analyses/${encodeURIComponent(target.analysisId)}`)
      ) {
        ++targetRequestId.current;
        window.history.replaceState({}, '', '/');
        setActive(null);
        setShowForm(false);
        setLoading(false);
      }

      setNotice(`"${target.name}" and its reviews were deleted.`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not delete this place.',
      );
    } finally {
      setDeletingId(null);
    }
  };

  const renameAnalysis = async (
    analysis: SavedAnalysis,
    newName: string,
  ): Promise<boolean> => {
    setError('');
    setNotice('');
    try {
      const renamed = await targetsApi.renameAnalysis(
        await token(),
        analysis.id,
        newName,
      );
      setAnalyses((current) =>
        current.map((item) => (item.id === renamed.id ? renamed : item)),
      );
      setNotice('Analysis renamed successfully.');
      return true;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not rename this analysis.',
      );
      return false;
    }
  };

  const saveAsAnalysis = async (
    analysis: SavedAnalysis,
    newName: string,
  ): Promise<boolean> => {
    setError('');
    setNotice('');
    try {
      const copy = await targetsApi.saveAsAnalysis(
        await token(),
        analysis.id,
        newName,
      );
      setAnalyses((current) => [copy, ...current]);
      const sourceTarget = targets.find(
        (target) => target.id === analysis.analysisTargetId,
      );
      setTargets((current) => [
        {
          id: copy.analysisTargetId,
          name: sourceTarget?.name ?? analysis.name,
          platform: sourceTarget?.platform ?? 'google',
          sourceReference: copy.sourceReference,
          reviews: [],
        },
        ...current,
      ]);
      setNotice('Analysis copied successfully.');
      return true;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not copy this analysis.',
      );
      return false;
    }
  };

  const ingest = async () => {
    if (!active) return;
    const targetId = active.id;
    const analysisId = active.analysisId;
    const requestId = targetRequestId.current;
    const isCurrentTarget = () =>
      requestId === targetRequestId.current &&
      (window.location.pathname ===
        `/targets/${encodeURIComponent(targetId)}` ||
        (analysisId !== undefined &&
          window.location.pathname ===
            `/analyses/${encodeURIComponent(analysisId)}`));
    setProcessing(true);
    setError('');
    setNotice('');
    try {
      const result = await targetsApi.ingest(await token(), targetId);
      if (isCurrentTarget()) {
        // The response includes the *accumulated* dataset, not just the
        // current provider page. Older server responses still work.
        if (result.dataset) {
          const added = result.attempt.savedCount ?? 0;
          const updated = result.updatedCount ?? 0;
          setNotice(
            `Reviews refreshed: ${added} new, ${updated} updated. ` +
              `${result.dataset.reviewCount} total saved reviews.`,
          );
        } else {
          setNotice(
            result.attempt.savedCount === 0
              ? 'No additional reviews were available to import.'
              : 'Review ingestion completed successfully.',
          );
        }
        if (analysisId) await openAnalysis(analysisId);
        else await openTarget(targetId);
      }
    } catch (err) {
      if (!isCurrentTarget()) return;
      const ingestionError =
        err instanceof Error ? err.message : 'Could not start ingestion.';
      setError(ingestionError);
      try {
        const refreshed = analysisId
          ? await targetsApi.getAnalysis(await token(), analysisId)
          : await targetsApi.get(await token(), targetId);
        if (isCurrentTarget()) {
          setActive((current) =>
            current?.id === targetId ? refreshed : current,
          );
        }
      } catch (refreshError) {
        if (!isCurrentTarget()) return;
        const refreshMessage =
          refreshError instanceof Error
            ? refreshError.message
            : 'Unable to refresh this place.';
        setError(`${ingestionError} ${refreshMessage}`);
      }
    } finally {
      setProcessing(false);
    }
  };

  const reviewCount = active?.reviews?.length ?? 0;
  const totalReviewCount = active?.reviewCount ?? reviewCount;
  const rejectedCount = active?.rejectedCount ?? 0;
  const averageRating =
    active?.averageRating != null
      ? active.averageRating.toFixed(1)
      : reviewCount
        ? (
            (active?.reviews ?? []).reduce(
              (sum, review) => sum + review.rating,
              0,
            ) / reviewCount
          ).toFixed(1)
        : null;
  const importStatus = processing
    ? 'processing'
    : (active?.ingestionStatus ?? 'not-started');
  const importLabel =
    importStatus === 'succeeded'
      ? 'Imported'
      : importStatus === 'failed'
        ? 'Import failed'
        : importStatus === 'processing'
          ? 'Importing…'
          : 'Not imported';

  return (
    <main className="page">
      {active && !showForm && (
        <nav className="dashboard-breadcrumb" aria-label="Breadcrumb">
          <button type="button" onClick={() => navigate()}>
            My Places
          </button>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{active.analysisName ?? active.name}</span>
        </nav>
      )}
      <div className="page-heading">
        <div>
          <p className="eyebrow">
            {active && !showForm ? 'REVIEW DASHBOARD' : 'MY PLACES'}
          </p>
          <h1>
            {active && !showForm
              ? (active.analysisName ?? active.name)
              : showForm
                ? 'Add a Place'
                : 'My Places'}
          </h1>
          <p className="muted">
            {active && !showForm
              ? 'Understand what customers are saying, one review at a time.'
              : showForm
                ? 'Save a business to start exploring its reviews.'
                : 'All your saved businesses, ready to explore.'}
          </p>
        </div>
        <div className="actions">
          {active && !showForm ? (
            <>
              <button
                type="button"
                className="button secondary"
                onClick={() => navigate()}
              >
                My places
              </button>
              {targets.length > 1 && (
                <label className="active-target-select">
                  Active place
                  <select
                    value={active.id}
                    onChange={(event) => {
                      const selected = analyses.find(
                        (analysis) =>
                          analysis.analysisTargetId === event.target.value,
                      );
                      if (selected) navigateToAnalysis(selected.id);
                      else navigate(event.target.value);
                    }}
                    disabled={loading || processing || deletingId !== null}
                  >
                    {targets.map((target) => (
                      <option key={target.id} value={target.id}>
                        {target.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="dashboard-export">
                <button
                  type="button"
                  className="button secondary"
                  aria-haspopup="menu"
                  aria-expanded={dashboardExportOpen}
                  onClick={() => setDashboardExportOpen((open) => !open)}
                  disabled={dashboardExporting || processing}
                >
                  {dashboardExporting ? 'Exporting…' : 'Export'}
                </button>
                {dashboardExportOpen && (
                  <div
                    className="dashboard-export__menu"
                    role="menu"
                    aria-label="Export review dashboard"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void exportDashboard('csv')}
                      disabled={dashboardExporting}
                    >
                      CSV
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void exportDashboard('markdown')}
                      disabled={dashboardExporting}
                    >
                      Markdown
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="button primary"
                title="Import new reviews and safely refresh already saved ones"
                disabled={processing || deletingId !== null}
                onClick={() => void ingest()}
              >
                {processing ? 'Importing reviews…' : 'Import reviews'}
              </button>
              <button
                type="button"
                className="button danger-outline"
                disabled={processing || deletingId !== null}
                onClick={() => void deletePlace(active)}
              >
                {deletingId === active.id ? 'Deleting…' : 'Delete place'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="button secondary"
                onClick={() => navigate()}
              >
                My places
              </button>
              {!showForm && (
                <button
                  type="button"
                  className="button primary"
                  onClick={() => {
                    navigate();
                    setShowForm(true);
                  }}
                >
                  + Add place
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {error && (
        <div role="alert" className="alert error">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="alert success">
          {notice}
        </div>
      )}
      {loading && <p role="status">Loading your places…</p>}
      {!loading && showForm && (
        <section className="panel">
          <h2>Add a place</h2>
          <form onSubmit={(event) => void create(event)}>
            <label htmlFor="target-name">Analysis name</label>
            <input
              id="target-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
              placeholder="Example: Downtown customer feedback"
            />
            <label htmlFor="target-platform">Review platform</label>
            <input id="target-platform" value="Google Maps" readOnly />
            <label htmlFor="target-source">Google Maps source URL</label>
            <input
              id="target-source"
              type="url"
              value={sourceReference}
              onChange={(event) => setSourceReference(event.target.value)}
              required
              placeholder="https://www.google.com/maps/place/..."
            />
            <p className="hint">
              Paste the public listing URL. ReviewLens uses this saved URL as
              the source for ingestion.
            </p>
            <div className="actions">
              <button
                className="button secondary"
                type="button"
                onClick={() => setShowForm(false)}
              >
                Cancel
              </button>
              <button
                className="button primary"
                disabled={saving}
                type="submit"
              >
                {saving ? 'Saving…' : 'Save place'}
              </button>
            </div>
          </form>
        </section>
      )}
      {!showForm && active && (
        <div className="review-dashboard">
          <section className="dashboard-overview" aria-label="Review overview">
            <div className="dashboard-source-row">
              <span className="dashboard-platform">Google Maps reviews</span>
              <span
                className={`dashboard-status dashboard-status--${importStatus}`}
              >
                <span aria-hidden="true" className="dashboard-status-dot" />
                {importLabel}
              </span>
              <a href={active.sourceReference} target="_blank" rel="noreferrer">
                View source <span aria-hidden="true">↗</span>
              </a>
            </div>
            {active.ingestionError && (
              <p className="dashboard-ingestion-error" role="alert">
                Last import: {active.ingestionError}
                {totalReviewCount > 0 &&
                  ' Your previously saved reviews remain available.'}
              </p>
            )}
            <div className="dashboard-metrics">
              <div className="dashboard-metric">
                <span
                  className="dashboard-metric-icon dashboard-metric-icon--rating"
                  aria-hidden="true"
                >
                  ★
                </span>
                <div>
                  <p className="dashboard-metric-label">Average rating</p>
                  <p className="dashboard-metric-value">
                    {averageRating ?? '—'}{' '}
                    <span>{averageRating ? '/ 5' : 'No ratings yet'}</span>
                  </p>
                </div>
              </div>
              <div className="dashboard-metric">
                <span className="dashboard-metric-icon" aria-hidden="true">
                  ▤
                </span>
                <div>
                  <p className="dashboard-metric-label">Imported reviews</p>
                  <p className="dashboard-metric-value">
                    {totalReviewCount.toLocaleString()}
                  </p>
                </div>
              </div>
              <div className="dashboard-metric">
                <span className="dashboard-metric-icon" aria-hidden="true">
                  ▤
                </span>
                <div>
                  <p className="dashboard-metric-label">Rejected reviews</p>
                  <p className="dashboard-metric-value">
                    {rejectedCount.toLocaleString()}
                  </p>
                </div>
              </div>
              <div className="dashboard-metric">
                <span
                  className="dashboard-metric-icon dashboard-metric-icon--status"
                  aria-hidden="true"
                >
                  ↻
                </span>
                <div>
                  <p className="dashboard-metric-label">Last import status</p>
                  <p className="dashboard-metric-value dashboard-metric-value--status">
                    {importLabel}
                  </p>
                </div>
              </div>
            </div>
          </section>

          <TemplateExecutionPanel
            key={`templates-${active.analysisId ?? active.id}`}
            targetId={active.id}
            canRun={totalReviewCount > 0}
            suspended={loading || processing || deletingId !== null}
            getToken={token}
          />

          <ReviewQA
            key={`qa-${active.id}`}
            targetName={active.name}
            canAsk={reviewCount > 0}
            onLoadHistory={loadQaHistory}
            onClearHistory={async () =>
              targetsApi.clearQaHistory(await token(), active.id)
            }
            onAsk={async (question) =>
              targetsApi.ask(await token(), active.id, question)
            }
          />

          <ReviewBrowser
            key={`reviews-${active.analysisId ?? active.id}`}
            placeName={active.name}
            onLoadReviews={loadReviews}
            suspended={loading}
          />
        </div>
      )}
      {!loading && !showForm && !active && (
        <SavedPlaces
          analyses={analyses}
          onOpen={navigateToAnalysis}
          onAdd={() => setShowForm(true)}
          onDelete={(analysis) => {
            const target = targets.find(
              (item) => item.id === analysis.analysisTargetId,
            );
            if (target) void deletePlace(target);
          }}
          onRename={renameAnalysis}
          onSaveAs={saveAsAnalysis}
          onLoadAnalysisWorkspace={async (analysis, format) => {
            const sessionToken = await token();
            const workspace = await targetsApi.getAnalysis(
              sessionToken,
              analysis.id,
            );
            return format === 'csv'
              ? {
                  ...workspace,
                  ...(await targetsApi.listReviews(
                    sessionToken,
                    analysis.analysisTargetId,
                  )),
                }
              : workspace;
          }}
          onLoadQaHistory={async (analysis) =>
            targetsApi.listQaHistory(await token(), analysis.analysisTargetId)
          }
          deletingId={deletingId}
        />
      )}
    </main>
  );
}

function AuthenticatedContent() {
  const { userId } = useAuth();
  const [templatesOpen, setTemplatesOpen] = useState(
    () => window.location.pathname === '/analysis-templates',
  );

  useEffect(() => {
    const onPopState = () =>
      setTemplatesOpen(window.location.pathname === '/analysis-templates');
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    window.history.pushState({}, '', event.currentTarget.pathname);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  return (
    <>
      <nav className="app-nav" aria-label="Primary">
        <a
          href="/"
          aria-current={!templatesOpen ? 'page' : undefined}
          onClick={navigate}
        >
          My Places
        </a>
        <a
          href="/analysis-templates"
          aria-current={templatesOpen ? 'page' : undefined}
          onClick={navigate}
        >
          Analysis Templates
        </a>
      </nav>
      {templatesOpen ? (
        <AnalysisTemplates key={userId} />
      ) : (
        <Workspace key={userId} />
      )}
    </>
  );
}

export default function App() {
  return (
    <>
      <header className="topbar">
        <div className="brand">
          Review<span>Lens</span>
        </div>
        <div className="account">
          <SignedOut>
            <SignInButton>
              <button className="button primary">Sign in</button>
            </SignInButton>
          </SignedOut>
          <SignedIn>
            <UserButton />
          </SignedIn>
        </div>
      </header>
      <SignedOut>
        <main className="welcome">
          <p className="eyebrow">REVIEW INTELLIGENCE</p>
          <h1>Understand your reviews.</h1>
          <p>
            Bring your Google Maps reviews together and prepare them for
            meaningful analysis.
          </p>
          <SignInButton>
            <button className="button primary">Get started</button>
          </SignInButton>
        </main>
      </SignedOut>
      <SignedIn>
        <AuthenticatedContent />
      </SignedIn>
    </>
  );
}
