import type {
  AnalysisTarget,
  QaHistoryEntry,
  SavedAnalysis,
} from './targetsApi';

export type ExportFormat = 'csv' | 'markdown';

function csvValue(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function markdownValue(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function downloadAnalysis(
  analysis: SavedAnalysis,
  format: ExportFormat,
  workspace: AnalysisTarget,
  qaHistory: QaHistoryEntry[] = [],
): void {
  const isCsv = format === 'csv';
  const reviews = workspace.reviews ?? [];
  const content = isCsv
    ? [
        [
          'Rating',
          'Review text',
          'Review date',
          'Reviewer/display name',
          'Source review identifier',
          'Source URL',
        ]
          .map(csvValue)
          .join(','),
        ...reviews.map((review) =>
          [
            String(review.rating),
            review.reviewText,
            review.reviewedAt ?? '',
            review.reviewerName?.trim() ?? '',
            // These prefixes identify local deduplication keys, not provider IDs.
            /^(fallback|fingerprint):/.test(review.sourceReviewId ?? '')
              ? ''
              : (review.sourceReviewId ?? ''),
            review.reviewUrl ?? '',
          ]
            .map(csvValue)
            .join(','),
        ),
      ].join('\r\n')
    : [
        `# ${markdownValue(analysis.name)}`,
        '',
        '## Source information',
        '',
        `- Place: ${markdownValue(workspace.name)}`,
        `- Platform: ${markdownValue(workspace.platform)}`,
        `- Source URL: ${markdownValue(analysis.sourceReference)}`,
        `- Analysis ID: ${markdownValue(analysis.id)}`,
        `- Target ID: ${markdownValue(analysis.analysisTargetId)}`,
        '',
        '## Ingestion summary',
        '',
        `- Status: ${markdownValue(workspace.ingestionStatus ?? 'Not started')}`,
        `- Reviews: ${workspace.reviewCount ?? reviews.length}`,
        `- Average rating: ${
          workspace.averageRating == null
            ? 'Not available'
            : `${workspace.averageRating.toFixed(1)} / 5`
        }`,
        `- Rejected reviews: ${workspace.rejectedCount ?? 0}`,
        ...(workspace.ingestionError
          ? [`- Ingestion error: ${markdownValue(workspace.ingestionError)}`]
          : []),
        '',
        '## Q&A history',
        '',
        ...(qaHistory.length === 0
          ? ['No saved questions yet.', '']
          : qaHistory.flatMap((entry) => [
              `### ${markdownValue(entry.question)}`,
              '',
              `- Asked: ${markdownValue(entry.createdAt)}`,
              `- Status: ${markdownValue(entry.response.status)}`,
              `- Evidence reviews used: ${entry.response.reviewsUsed} of ${entry.response.totalReviews}`,
              '',
              markdownValue(entry.response.answer),
              '',
              '#### Associated evidence',
              '',
              ...(entry.response.evidence?.length
                ? entry.response.evidence.flatMap((evidence) => [
                    `- Review ${markdownValue(evidence.id)} (${evidence.rating}/5${evidence.reviewedAt ? `, ${markdownValue(evidence.reviewedAt)}` : ''}): ${markdownValue(evidence.text)}`,
                  ])
                : ['Evidence was not captured for this response.']),
              '',
            ])),
      ].join('\n');

  const safeName =
    analysis.name.replace(/[<>:"/\\|?*]/g, '-').trim() || 'saved-analysis';
  const blob = new Blob([content], {
    type: isCsv ? 'text/csv;charset=utf-8' : 'text/markdown;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeName}${isCsv ? '-reviews-' : '-analysis-'}${new Date().toISOString().replace(/[:.]/g, '-')}${isCsv ? '.csv' : '.md'}`;
  link.click();
  URL.revokeObjectURL(url);
}
