import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import {
  analysisTargets,
  analysisTemplates,
  savedAnalyses,
  qaHistory,
  templateRuns,
} from './schema.js';

describe('template run database schema', () => {
  it('keeps snapshots independent of templates and cascades only with the owning target', () => {
    const config = getTableConfig(templateRuns);
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'owner_id',
      'analysis_target_id',
      'execution',
      'completed_at',
      'saved_at',
    ]);
    expect(config.foreignKeys).toHaveLength(1);
    expect(config.foreignKeys[0]!.reference().foreignTable).toBe(
      analysisTargets,
    );
    expect(config.foreignKeys[0]!.onDelete).toBe('cascade');
    expect(config.indexes.map((index) => index.config.name)).toContain(
      'template_runs_owner_target_completed_idx',
    );
    expect(config.checks.map((check) => check.name)).toContain(
      'template_runs_execution_valid',
    );
    expect(templateRuns.savedAt.notNull).toBe(false);
  });
});

describe('analysis template database schema', () => {
  it('stores templates independently from targets with ordered questions and an owner index', () => {
    const config = getTableConfig(analysisTemplates);
    expect(config.name).toBe('analysis_templates');
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'owner_id',
      'name',
      'questions',
      'created_at',
      'updated_at',
    ]);
    expect(config.columns.every((column) => column.notNull)).toBe(true);
    expect(config.foreignKeys).toEqual([]);
    expect(analysisTemplates.questions.getSQLType()).toBe('text[]');
    expect(config.indexes.map((index) => index.config.name)).toContain(
      'analysis_templates_owner_id_idx',
    );
    expect(config.checks.map((check) => check.name)).toEqual([
      'analysis_templates_name_valid',
      'analysis_templates_questions_shape',
      ...[1, 2, 3, 4, 5].map(
        (position) => `analysis_templates_question_${position}_valid`,
      ),
    ]);
  });
});

describe('saved analysis database schema', () => {
  it('associates saved analyses with their target and enforces the name check', () => {
    const config = getTableConfig(savedAnalyses);
    const targetForeignKey = config.foreignKeys.find((foreignKey) =>
      foreignKey.reference().columns.includes(savedAnalyses.analysisTargetId),
    );

    expect(targetForeignKey?.reference().foreignTable).toBe(analysisTargets);
    expect(
      config.checks.some((check) => check.name === 'saved_analyses_name_valid'),
    ).toBe(true);
    expect(config.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'saved_analyses_owner_id_idx',
        'saved_analyses_target_id_idx',
      ]),
    );
  });
});

describe('S3-006 Q&A history database schema', () => {
  it('defines the required history columns, target relationship, constraint, and index', () => {
    const config = getTableConfig(qaHistory);

    expect(config.name).toBe('qa_history');

    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'analysis_target_id',
      'question',
      'response',
      'created_at',
    ]);

    expect(config.columns.every((column) => column.notNull)).toBe(true);

    const targetForeignKey = config.foreignKeys.find((foreignKey) =>
      foreignKey.reference().columns.includes(qaHistory.analysisTargetId),
    );

    expect(targetForeignKey?.reference().foreignTable).toBe(analysisTargets);

    expect(targetForeignKey?.reference().foreignColumns).toEqual([
      analysisTargets.id,
    ]);

    expect(targetForeignKey?.onDelete).toBe('cascade');

    expect(
      config.checks.some((check) => check.name === 'qa_history_question_valid'),
    ).toBe(true);

    expect(config.indexes.map((index) => index.config.name)).toContain(
      'qa_history_target_created_at_idx',
    );
  });
});
