import { useEffect, useRef, useState } from 'react';
import {
  analysisTemplatesApi,
  templateRunsApi,
  type AnalysisTemplate,
  type TemplateExecution,
} from '../analysisTemplatesApi';
import TemplateExecutionResults from './TemplateExecutionResults';
import SavedTemplateResults from './SavedTemplateResults';
import './TemplateExecutionPanel.css';

interface Props {
  targetId: string;
  canRun: boolean;
  suspended: boolean;
  getToken: () => Promise<string>;
}

// Key by target as well as the saved analysis in the workspace. Changing targets
// also resets state when this component is reused outside that workspace.
export default function TemplateExecutionPanel(props: Props) {
  return <TemplateRunner key={props.targetId} {...props} />;
}

function TemplateRunner({ targetId, canRun, suspended, getToken }: Props) {
  const [templates, setTemplates] = useState<AnalysisTemplate[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [reload, setReload] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [execution, setExecution] = useState<TemplateExecution | null>(null);
  const runRequest = useRef<AbortController | null>(null);
  const saveRequest = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedExecutionId, setSavedExecutionId] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState('');
  const selected = templates.find((template) => template.id === selectedId);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setListError('');
      try {
        const token = await getToken();
        controller.signal.throwIfAborted();
        const list = await analysisTemplatesApi.list(token, controller.signal);
        if (!controller.signal.aborted) setTemplates(list);
      } catch (err) {
        if (!controller.signal.aborted)
          setListError(
            err instanceof Error ? err.message : 'Could not load templates.',
          );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [getToken, reload]);

  useEffect(
    () => () => {
      runRequest.current?.abort();
      saveRequest.current?.abort();
    },
    [],
  );

  const run = async () => {
    if (
      !selected ||
      !canRun ||
      suspended ||
      runRequest.current ||
      saveRequest.current
    )
      return;
    const controller = new AbortController();
    runRequest.current = controller;
    setRunning(true);
    setError('');
    setExecution(null);
    setSavedExecutionId(null);
    setSaveNotice('');
    try {
      const token = await getToken();
      controller.signal.throwIfAborted();
      const result = await analysisTemplatesApi.execute(
        token,
        targetId,
        selected.id,
        controller.signal,
      );
      if (!controller.signal.aborted) setExecution(result);
    } catch (err) {
      if (!controller.signal.aborted)
        setError(
          err instanceof Error
            ? err.message
            : 'Could not run this template. Please try again.',
        );
    } finally {
      if (!controller.signal.aborted) {
        runRequest.current = null;
        setRunning(false);
      }
    }
  };

  const save = async () => {
    if (
      !execution ||
      saveRequest.current ||
      savedExecutionId === execution.id ||
      suspended
    )
      return;
    const controller = new AbortController();
    saveRequest.current = controller;
    setSaving(true);
    setError('');
    setSaveNotice('');
    try {
      const token = await getToken();
      controller.signal.throwIfAborted();
      await templateRunsApi.save(
        token,
        targetId,
        execution.id,
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setSavedExecutionId(execution.id);
        setSaveNotice('Template result saved.');
      }
    } catch (err) {
      if (!controller.signal.aborted)
        setError(
          err instanceof Error
            ? err.message
            : 'Could not save this result. Please try again.',
        );
    } finally {
      if (!controller.signal.aborted) {
        saveRequest.current = null;
        setSaving(false);
      }
    }
  };

  return (
    <section
      className="panel template-execution"
      aria-label="Run an analysis template"
      aria-busy={running}
    >
      <p className="eyebrow">REUSABLE QUESTIONS</p>
      <h2>Run an Analysis Template</h2>
      <p className="muted">
        Run saved questions against this place’s persisted reviews.
        Review-browser filters do not change the dataset used here.
      </p>
      {!canRun && (
        <p className="hint">
          Import reviews successfully before running a template.
        </p>
      )}
      {loading ? (
        <p role="status">Loading available templates…</p>
      ) : listError ? (
        <div>
          <p role="alert" className="alert error">
            {listError}
          </p>
          <button
            className="button secondary"
            onClick={() => setReload((value) => value + 1)}
          >
            Retry templates
          </button>
        </div>
      ) : templates.length === 0 ? (
        <p className="hint">
          No templates available. Create one in Analysis Templates, then return
          here.
        </p>
      ) : (
        <>
          <label htmlFor="execution-template">Analysis template</label>
          <select
            id="execution-template"
            value={selectedId}
            disabled={running || saving || suspended}
            onChange={(event) => {
              setSelectedId(event.target.value);
              setExecution(null);
              setError('');
              setSaveNotice('');
            }}
          >
            <option value="">Select a template</option>
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
              </option>
            ))}
          </select>
          {selected && (
            <div className="template-execution__preview">
              <h3>Questions to run</h3>
              <ol>
                {selected.questions.map((question, index) => (
                  <li key={index}>{question}</li>
                ))}
              </ol>
            </div>
          )}
          <button
            className="button primary"
            disabled={!selected || !canRun || suspended || running || saving}
            onClick={() => void run()}
          >
            {running ? 'Running template…' : 'Run Template'}
          </button>
        </>
      )}
      {running && (
        <p role="status" className="hint">
          Executing questions in order. Answers will appear when the run
          finishes; this may take a few minutes.
        </p>
      )}
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      {execution && execution.analysisTargetId === targetId && (
        <>
          <TemplateExecutionResults
            execution={execution}
            targetId={targetId}
            saved={savedExecutionId === execution.id}
          />
          <button
            className="button primary"
            disabled={
              saving ||
              running ||
              suspended ||
              savedExecutionId === execution.id
            }
            onClick={() => void save()}
          >
            {saving
              ? 'Saving result…'
              : savedExecutionId === execution.id
                ? 'Result saved'
                : 'Save result'}
          </button>
        </>
      )}
      {saveNotice && (
        <p role="status" className="alert success">
          {saveNotice}
        </p>
      )}
      <SavedTemplateResults
        targetId={targetId}
        getToken={getToken}
        refreshVersion={savedExecutionId}
        suspended={suspended || saving || running}
        onDelete={(id) => {
          if (execution?.id === id) {
            setExecution(null);
            setSavedExecutionId(null);
            setSaveNotice('');
          }
        }}
      />
    </section>
  );
}
