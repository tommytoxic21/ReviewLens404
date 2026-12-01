export interface AnalysisTemplateInput {
  name: string;
  questions: string[];
}

export class AnalysisTemplateValidationError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'AnalysisTemplateValidationError';
  }
}

export function validateTemplateId(value: string): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new AnalysisTemplateValidationError(
      'Analysis template ID is invalid.',
    );
  }
}

function validateText(
  value: unknown,
  label: string,
  maxLength: number,
): string {
  if (typeof value !== 'string') {
    throw new AnalysisTemplateValidationError(`${label} must be a string.`);
  }
  const text = value.trim();
  if (!text || text.length > maxLength || text.includes('\0')) {
    throw new AnalysisTemplateValidationError(
      `${label} must contain between 1 and ${maxLength} characters and no null characters.`,
    );
  }
  return text;
}

export function validateTemplateInput(input: unknown): AnalysisTemplateInput;
export function validateTemplateInput(
  input: unknown,
  partial: true,
): Partial<AnalysisTemplateInput>;
export function validateTemplateInput(
  input: unknown,
  partial = false,
): Partial<AnalysisTemplateInput> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AnalysisTemplateValidationError(
      'Template input must be an object.',
    );
  }
  const keys = Object.keys(input);
  if (
    !keys.length ||
    keys.some((key) => key !== 'name' && key !== 'questions')
  ) {
    throw new AnalysisTemplateValidationError(
      'Only name and questions can be provided.',
    );
  }
  const result: Partial<AnalysisTemplateInput> = {};
  if (!partial || 'name' in input) {
    result.name = validateText(
      Reflect.get(input, 'name'),
      'Template name',
      200,
    );
  }
  if (!partial || 'questions' in input) {
    const questions: unknown = Reflect.get(input, 'questions');
    if (
      !Array.isArray(questions) ||
      questions.length < 1 ||
      questions.length > 5
    ) {
      throw new AnalysisTemplateValidationError(
        'Templates must contain between 1 and 5 questions.',
      );
    }
    result.questions = Array.from(questions, (question) =>
      validateText(question, 'Question', 500),
    );
  }
  return result;
}
