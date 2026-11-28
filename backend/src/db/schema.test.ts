import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { analysisTargets, savedAnalyses } from './schema.js';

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
