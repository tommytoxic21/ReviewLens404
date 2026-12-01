import { useRef, useState } from 'react';
import type { AnalysisTemplateInput } from '../analysisTemplatesApi';

interface Props {
  initialValue: AnalysisTemplateInput;
  onSave: (input: AnalysisTemplateInput) => Promise<void>;
  onCancel: () => void;
}

// API-independent editor, also usable when templates are selected in a workspace.
export default function AnalysisTemplateForm({
  initialValue,
  onSave,
  onCancel,
}: Props) {
  const [name, setName] = useState(initialValue.name);
  const [questions, setQuestions] = useState(() =>
    initialValue.questions.map((text, id) => ({ id, text })),
  );
  const nextId = useRef(questions.length);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const input = {
      name: name.trim(),
      questions: questions.map(({ text }) => text.trim()),
    };
    if (!input.name || input.name.length > 200 || input.name.includes('\0')) {
      setError(
        'Enter a template name of 1–200 characters with no null characters.',
      );
      return;
    }
    if (
      input.questions.length < 1 ||
      input.questions.length > 5 ||
      input.questions.some(
        (question) =>
          !question || question.length > 500 || question.includes('\0'),
      )
    ) {
      setError(
        'Enter 1–5 questions, each containing 1–500 characters with no null characters.',
      );
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(input);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not save this template.',
      );
    } finally {
      setSaving(false);
    }
  };

  const move = (index: number, direction: number) => {
    setQuestions((current) => {
      const reordered = [...current];
      [reordered[index], reordered[index + direction]] = [
        reordered[index + direction],
        reordered[index],
      ];
      return reordered;
    });
  };

  return (
    <form
      className="template-form"
      onSubmit={(event) => void submit(event)}
      noValidate
    >
      <fieldset disabled={saving}>
        <legend className="sr-only">Template details</legend>
        <label htmlFor="template-name">Template name</label>
        <input
          id="template-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={200}
          required
          autoFocus
          aria-describedby="template-name-hint"
        />
        <p id="template-name-hint" className="hint">
          1–200 characters. Choose a name you can recognize later.
        </p>
        <h3>Questions ({questions.length}/5)</h3>
        <p className="muted">
          Add up to five questions in the order you want to use them.
        </p>
        <ol className="template-form__questions">
          {questions.map((question, index) => (
            <li key={question.id}>
              <label htmlFor={`template-question-${question.id}`}>
                Question {index + 1}
              </label>
              <textarea
                id={`template-question-${question.id}`}
                rows={3}
                value={question.text}
                maxLength={500}
                required
                aria-describedby={`template-question-hint-${question.id}`}
                onChange={(event) =>
                  setQuestions((current) =>
                    current.map((item) =>
                      item.id === question.id
                        ? { ...item, text: event.target.value }
                        : item,
                    ),
                  )
                }
              />
              <p className="hint" id={`template-question-hint-${question.id}`}>
                {question.text.length}/500 characters
              </p>
              <div className="actions">
                <button
                  className="button secondary"
                  type="button"
                  aria-label={`Move question ${index + 1} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  Move up
                </button>
                <button
                  className="button secondary"
                  type="button"
                  aria-label={`Move question ${index + 1} down`}
                  disabled={index === questions.length - 1}
                  onClick={() => move(index, 1)}
                >
                  Move down
                </button>
                <button
                  className="button danger-outline"
                  type="button"
                  aria-label={`Remove question ${index + 1}`}
                  disabled={questions.length === 1}
                  onClick={() =>
                    setQuestions((current) =>
                      current.filter((item) => item.id !== question.id),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ol>
        <button
          type="button"
          className="button secondary"
          disabled={questions.length >= 5}
          onClick={() => {
            const id = nextId.current++;
            setQuestions((current) => [...current, { id, text: '' }]);
          }}
        >
          Add question
        </button>
        {error && (
          <p className="alert error" role="alert">
            {error}
          </p>
        )}
        <div className="actions template-form__footer">
          <button className="button primary" type="submit">
            {saving ? 'Saving…' : 'Save template'}
          </button>
          <button className="button secondary" type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}
