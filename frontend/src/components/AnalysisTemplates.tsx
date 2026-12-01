import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@clerk/clerk-react';
import {
  analysisTemplatesApi,
  type AnalysisTemplate,
  type AnalysisTemplateInput,
} from '../analysisTemplatesApi';
import AnalysisTemplateForm from './AnalysisTemplateForm';
import './AnalysisTemplates.css';

export default function AnalysisTemplates() {
  const { getToken } = useAuth();
  const [templates, setTemplates] = useState<AnalysisTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [editor, setEditor] = useState<AnalysisTemplate | 'new' | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  const token = useCallback(async () => {
    const value = await getToken();
    if (!value)
      throw new Error('Your session has expired. Please sign in again.');
    return value;
  }, [getToken]);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setLoadError('');
      try {
        const sessionToken = await token();
        controller.signal.throwIfAborted();
        const result = await analysisTemplatesApi.list(
          sessionToken,
          controller.signal,
        );
        if (!controller.signal.aborted) setTemplates(result);
      } catch (err) {
        if (!controller.signal.aborted)
          setLoadError(
            err instanceof Error
              ? err.message
              : 'Could not load your templates.',
          );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [token, reload]);

  const edit = async (id: string) => {
    setPending(id);
    setError('');
    setNotice('');
    try {
      const template = await analysisTemplatesApi.get(await token(), id);
      setEditor(template);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not open this template.',
      );
    } finally {
      setPending(null);
    }
  };

  const save = async (
    input: AnalysisTemplateInput,
    editing: AnalysisTemplate | 'new',
  ) => {
    const saved =
      editing === 'new'
        ? await analysisTemplatesApi.create(await token(), input)
        : await analysisTemplatesApi.update(await token(), editing.id, input);
    setTemplates((current) =>
      editing === 'new'
        ? [saved, ...current]
        : current.map((item) => (item.id === saved.id ? saved : item)),
    );
    setNotice(
      editing === 'new'
        ? 'Template created successfully.'
        : 'Template updated successfully.',
    );
    setEditor(null);
  };

  const remove = async (template: AnalysisTemplate) => {
    if (
      !window.confirm(
        `Permanently delete "${template.name}"? This cannot be undone.`,
      )
    )
      return;
    setPending(template.id);
    setError('');
    setNotice('');
    try {
      await analysisTemplatesApi.remove(await token(), template.id);
      setTemplates((current) =>
        current.filter((item) => item.id !== template.id),
      );
      setNotice('Template deleted successfully.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not delete this template.',
      );
    } finally {
      setPending(null);
    }
  };

  return (
    <main className="page analysis-templates">
      <div className="page-heading">
        <div>
          <p className="eyebrow">YOUR QUESTION LIBRARY</p>
          <h1>Analysis Templates</h1>
          <p className="muted">
            Save reusable review-analysis questions for any of your places.
          </p>
        </div>
        {!editor && (
          <button
            className="button primary"
            disabled={loading || !!loadError || pending !== null}
            onClick={() => {
              setEditor('new');
              setNotice('');
              setError('');
            }}
          >
            Create template
          </button>
        )}
      </div>
      {notice && (
        <p className="alert success" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p role="status">Loading templates…</p>
      ) : loadError ? (
        <div className="panel">
          <p className="alert error" role="alert">
            {loadError}
          </p>
          <button
            className="button secondary"
            onClick={() => setReload((value) => value + 1)}
          >
            Retry loading templates
          </button>
        </div>
      ) : editor ? (
        <section className="panel" aria-labelledby="template-editor-title">
          <h2 id="template-editor-title">
            {editor === 'new' ? 'Create template' : 'Edit template'}
          </h2>
          <AnalysisTemplateForm
            initialValue={
              editor === 'new' ? { name: '', questions: [''] } : editor
            }
            onSave={(input) => save(input, editor)}
            onCancel={() => setEditor(null)}
          />
        </section>
      ) : templates.length === 0 ? (
        <section className="panel empty">
          <h2>No templates yet</h2>
          <p>
            Create a template to keep your favorite review-analysis questions
            together.
          </p>
        </section>
      ) : (
        <section
          className="template-list"
          aria-label="Saved templates"
          aria-busy={pending !== null}
        >
          {pending && <p role="status">Updating templates…</p>}
          {templates.map((template) => (
            <article
              className="panel template-card"
              key={template.id}
              aria-labelledby={`template-${template.id}`}
            >
              <h2 id={`template-${template.id}`}>{template.name}</h2>
              <ol className="template-card__questions">
                {template.questions.map((question, index) => (
                  <li key={index}>{question}</li>
                ))}
              </ol>
              <div className="actions">
                <button
                  className="button secondary"
                  disabled={pending !== null}
                  onClick={() => void edit(template.id)}
                  aria-label={`Edit ${template.name}`}
                >
                  Edit
                </button>
                <button
                  className="button danger-outline"
                  disabled={pending !== null}
                  onClick={() => void remove(template)}
                  aria-label={`Delete ${template.name}`}
                >
                  Delete
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
