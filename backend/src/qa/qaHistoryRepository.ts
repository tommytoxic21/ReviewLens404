import { asc, eq } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import type { Database } from '../db/client.js';
import { qaHistory, type QaHistory } from '../db/schema.js';
import { requireAnalysisTargetForOwner } from '../analysisTargets/analysisTargetRepository.js';

export async function saveQaHistoryForOwnedTarget(
  db: Database,
  authentication: AuthenticationContext,
  targetId: string,
  question: string,
  response: QaHistory['response'],
): Promise<QaHistory> {
  const target = await requireAnalysisTargetForOwner(
    db,
    authentication,
    targetId,
  );

  const [saved] = await db
    .insert(qaHistory)
    .values({
      analysisTargetId: target.id,
      question,
      response,
    })
    .returning();

  if (!saved) {
    throw new Error('Failed to save Q&A history.');
  }

  return saved;
}

export async function listQaHistoryForOwnedTarget(
  db: Database,
  authentication: AuthenticationContext,
  targetId: string,
): Promise<QaHistory[]> {
  const target = await requireAnalysisTargetForOwner(
    db,
    authentication,
    targetId,
  );

  return db
    .select()
    .from(qaHistory)
    .where(eq(qaHistory.analysisTargetId, target.id))
    .orderBy(asc(qaHistory.createdAt), asc(qaHistory.id));
}

export async function clearQaHistoryForOwnedTarget(
  db: Database,
  authentication: AuthenticationContext,
  targetId: string,
): Promise<void> {
  const target = await requireAnalysisTargetForOwner(
    db,
    authentication,
    targetId,
  );

  await db.delete(qaHistory).where(eq(qaHistory.analysisTargetId, target.id));
}
