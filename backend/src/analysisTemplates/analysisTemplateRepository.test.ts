import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client.js';
import { createAnalysisTemplate } from './analysisTemplateRepository.js';
import { validateTemplateInput } from './analysisTemplateValidation.js';

describe('analysis template repository failures', () => {
  it('fails explicitly when an insert does not return a persisted record', async () => {
    const db = {
      insert: vi.fn().mockReturnValue({
        values: vi
          .fn()
          .mockReturnValue({ returning: vi.fn().mockResolvedValue([]) }),
      }),
    } as unknown as Database;
    await expect(
      createAnalysisTemplate(
        db,
        { userId: 'owner' },
        { name: 'Template', questions: ['Question?'] },
      ),
    ).rejects.toThrow('Failed to create analysis template.');
  });

  it('rejects sparse arrays and explicitly undefined patch values', () => {
    expect(() =>
      validateTemplateInput({ name: 'Template', questions: Array(2) }),
    ).toThrow('Question must be a string.');
    expect(() => validateTemplateInput({ name: undefined }, true)).toThrow(
      'Template name must be a string.',
    );
    expect(() => validateTemplateInput({ questions: undefined }, true)).toThrow(
      'Templates must contain between 1 and 5 questions.',
    );
  });
});
