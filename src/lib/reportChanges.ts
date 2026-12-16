// Whether a report's draft differs from what is currently published.
// Shared by the student draft save and the admin artifact embed so both
// compute the flag the same way.

/** Max report body length (~50K Chinese chars — plenty for a graduate paper). */
export const REPORT_CONTENT_MAX = 200_000;

export interface ReportChangeState {
  contentMd: string;
  publishedAt: unknown | null;
  adminWithdrawn?: boolean;
  publishedContentMd?: string;
  hasNewChanges: boolean;
}

export function computeHasNewChanges(data: ReportChangeState, newContentMd: string): boolean {
  const everPublished = data.publishedAt !== null || data.adminWithdrawn === true;
  if (!everPublished) return false;
  // Compare against the publish-time snapshot when we have one, so
  // add-then-delete reads as "no changes".
  if (data.publishedContentMd !== undefined) return newContentMd !== data.publishedContentMd;
  // Legacy reports without a snapshot: sticky flag until their next publish.
  return newContentMd !== data.contentMd || data.hasNewChanges;
}
