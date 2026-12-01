import { useEffect, useRef, useState } from 'react';
import {
  templateRunsApi,
  type SavedTemplateRun,
  type TemplateRunSummary,
} from '../analysisTemplatesApi';
import TemplateExecutionResults from './TemplateExecutionResults';

interface Props {
  targetId: string;
  getToken: () => Promise<string>;
  refreshVersion: string | null;
  suspended: boolean;
  onDelete: (id: string) => void;
}

export default function SavedTemplateResults({
  targetId,
  getToken,
  refreshVersion,
  suspended,
  onDelete,
}: Props) {
  const [runs, setRuns] = useState<TemplateRunSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [opened, setOpened] = useState<SavedTemplateRun | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setLoadError('');
      try {
        const token = await getToken();
        controller.signal.throwIfAborted();
        const results = await templateRunsApi.list(
          token,
          targetId,
          controller.signal,
        );
        if (!controller.signal.aborted) setRuns(results);
      } catch (err) {
        if (!controller.signal.aborted)
          setLoadError(
            err instanceof Error
              ? err.message
              : 'Could not load saved template results.',
          );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [targetId, getToken, refreshVersion, reload]);

  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );

  const actOnRun = async (run: TemplateRunSummary, remove: boolean) => {
    if (request.current || suspended) return;
    if (
      remove &&
      !window.confirm(
        `Delete the saved result for "${run.templateName}"? This cannot be undone. The template and reviews will be kept.`,
      )
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError('');
    setNotice('');
    try {
      const token = await getToken();
      controller.signal.throwIfAborted();
      if (remove) {
        await templateRunsApi.remove(
          token,
          targetId,
          run.id,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setRuns((current) => current.filter((item) => item.id !== run.id));
          setOpened((current) =>
            current?.execution.id === run.id ? null : current,
          );
          onDelete(run.id);
          setNotice('Saved template result deleted.');
        }
      } else {
        const result = await templateRunsApi.get(
          token,
          targetId,
          run.id,
          controller.signal,
        );
        if (!controller.signal.aborted) setOpened(result);
      }
    } catch (err) {
      if (!controller.signal.aborted)
        setError(
          err instanceof Error
            ? err.message
            : 'Could not update saved template results.',
        );
    } finally {
      if (!controller.signal.aborted) {
        setPending(false);
        request.current = null;
      }
    }
  };

  return (
    <section
      className="template-execution__results"
      aria-label="Saved Template Results"
    >
      <h3>Saved Template Results</h3>
      <p className="muted">
        Reopen historical answers without running AI again.
      </p>
      {loading ? (
        <p role="status">Loading saved template results…</p>
      ) : loadError ? (
        <div>
          <p className="alert error" role="alert">
            {loadError}
          </p>
          <button
            className="button secondary"
            onClick={() => setReload((value) => value + 1)}
          >
            Retry saved results
          </button>
        </div>
      ) : runs.length === 0 ? (
        <p className="hint">No saved template results yet.</p>
      ) : (
        <ul className="saved-template-runs">
          {runs.map((run) => (
            <li key={run.id}>
              <h4>{run.templateName}</h4>
              <p>
                <time dateTime={run.completedAt}>
                  {new Date(run.completedAt).toLocaleString()}
                </time>{' '}
                ·{' '}
                {run.status === 'completed'
                  ? 'Completed'
                  : run.status === 'partial_failure'
                    ? 'Partially completed'
                    : 'Failed'}
              </p>
              <div className="actions">
                <button
                  className="button secondary"
                  disabled={pending || suspended}
                  onClick={() => void actOnRun(run, false)}
                  aria-label={`Open ${run.templateName} result`}
                >
                  Open result
                </button>
                <button
                  className="button danger-outline"
                  disabled={pending || suspended}
                  onClick={() => void actOnRun(run, true)}
                  aria-label={`Delete ${run.templateName} result`}
                >
                  Delete result
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pending && <p role="status">Updating saved template results…</p>}
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="alert success">
          {notice}
        </p>
      )}
      {opened && opened.execution.analysisTargetId === targetId && (
        <>
          <button className="button secondary" onClick={() => setOpened(null)}>
            Close saved result
          </button>
          <TemplateExecutionResults
            execution={opened.execution}
            targetId={targetId}
            historical
          />
        </>
      )}
    </section>
  );
}
