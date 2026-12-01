import { and, desc, eq, exists, isNotNull, sql } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import type { Database } from '../db/client.js';
import { analysisTargets, templateRuns } from '../db/schema.js';
import { requireAnalysisTargetForOwner } from '../analysisTargets/analysisTargetRepository.js';
import { listReviewsForOwnedTarget } from '../reviews/reviewRepository.js';
import { annotateHistoricalReview } from '../qa/historicalEvidence.js';
import type { TemplateExecution } from './templateExecutionService.js';

export class TemplateRunError extends Error {
  constructor(
    message = 'Saved template result was not found.',
    readonly statusCode = 404,
  ) {
    super(message);
    this.name = 'TemplateRunError';
  }
}

export interface SavedTemplateRun {
  execution: TemplateExecution;
  savedAt: Date;
}

function ownedRun(
  db: Database,
  user: AuthenticationContext,
  targetId: string,
  runId: string,
) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      runId,
    )
  ) {
    throw new TemplateRunError('Template execution ID is invalid.', 400);
  }
  return and(
    eq(templateRuns.id, runId),
    eq(templateRuns.ownerId, user.userId),
    eq(templateRuns.analysisTargetId, targetId),
    exists(
      db
        .select({ id: analysisTargets.id })
        .from(analysisTargets)
        .where(
          and(
            eq(analysisTargets.id, targetId),
            eq(analysisTargets.ownerId, user.userId),
          ),
        ),
    ),
  );
}

// Only invoked with the execution produced by our service, never request data.
export async function stageTemplateRun(
  db: Database,
  user: AuthenticationContext,
  execution: TemplateExecution,
): Promise<void> {
  await requireAnalysisTargetForOwner(db, user, execution.analysisTargetId);
  await db.insert(templateRuns).values({
    id: execution.id,
    ownerId: user.userId,
    analysisTargetId: execution.analysisTargetId,
    execution,
    completedAt: new Date(execution.completedAt),
  });
}

export async function saveTemplateRun(
  db: Database,
  user: AuthenticationContext,
  targetId: string,
  runId: string,
): Promise<SavedTemplateRun> {
  // Atomic and idempotent, including simultaneous saves or a retried response.
  const [run] = await db
    .update(templateRuns)
    .set({ savedAt: sql`coalesce(${templateRuns.savedAt}, now())` })
    .where(ownedRun(db, user, targetId, runId))
    .returning();
  if (!run?.savedAt) throw new TemplateRunError();
  return { execution: run.execution, savedAt: run.savedAt };
}

export async function listSavedTemplateRuns(
  db: Database,
  user: AuthenticationContext,
  targetId: string,
) {
  await requireAnalysisTargetForOwner(db, user, targetId);
  return db
    .select({
      id: templateRuns.id,
      templateName: sql<string>`${templateRuns.execution}->'template'->>'name'`,
      status: sql<
        TemplateExecution['status']
      >`${templateRuns.execution}->>'status'`,
      completedAt: templateRuns.completedAt,
      savedAt: templateRuns.savedAt,
    })
    .from(templateRuns)
    .where(
      and(
        eq(templateRuns.ownerId, user.userId),
        eq(templateRuns.analysisTargetId, targetId),
        isNotNull(templateRuns.savedAt),
      ),
    )
    .orderBy(desc(templateRuns.completedAt), templateRuns.id);
}

export async function getSavedTemplateRun(
  db: Database,
  user: AuthenticationContext,
  targetId: string,
  runId: string,
): Promise<SavedTemplateRun> {
  const [run] = await db
    .select()
    .from(templateRuns)
    .where(
      and(ownedRun(db, user, targetId, runId), isNotNull(templateRuns.savedAt)),
    )
    .limit(1);
  if (!run?.savedAt) throw new TemplateRunError();
  const currentReviews = await listReviewsForOwnedTarget(db, user, targetId);
  const currentById = new Map(
    currentReviews.map((review) => [review.id, review]),
  );
  const execution: TemplateExecution = {
    ...run.execution,
    results: run.execution.results.map((result) => {
      if (result.status === 'failed') return result;
      const supportingReviews = result.response.supportingReviews.map(
        (snapshot) => annotateHistoricalReview(snapshot, targetId, currentById),
      );
      const availabilityById = new Map(
        supportingReviews.map((review) => [review.id, review.availability]),
      );
      return {
        ...result,
        response: {
          ...result.response,
          supportingReviews,
          evidence: result.response.evidence.map((snapshot) => {
            const availability = availabilityById.get(snapshot.id);
            return availability ? { ...snapshot, availability } : snapshot;
          }),
        },
      };
    }),
  };
  return { execution, savedAt: run.savedAt };
}

export async function deleteSavedTemplateRun(
  db: Database,
  user: AuthenticationContext,
  targetId: string,
  runId: string,
): Promise<void> {
  const [deleted] = await db
    .delete(templateRuns)
    .where(
      and(ownedRun(db, user, targetId, runId), isNotNull(templateRuns.savedAt)),
    )
    .returning({ id: templateRuns.id });
  if (!deleted) throw new TemplateRunError();
}
