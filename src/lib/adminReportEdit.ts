// Admin edits to a student's report draft (title / summary / body).
// Pure helpers shared by the admin review page and adminSaveReportAction.

import { REPORT_CONTENT_MAX } from "@/lib/reportChanges";

// Same limits as the student editor (src/actions/report.ts).
export const ADMIN_EDIT_TITLE_MAX = 120;
export const ADMIN_EDIT_SUMMARY_MAX = 400;

export interface AdminReportEdit {
  title: string;
  summary: string;
  contentMd: string;
}

/** Trims the title and checks lengths. Returns null when the edit is invalid. */
export function validateAdminReportEdit(input: unknown): AdminReportEdit | null {
  if (!input || typeof input !== "object") return null;
  const { title, summary, contentMd } = input as Record<string, unknown>;
  if (typeof title !== "string" || typeof summary !== "string" || typeof contentMd !== "string") {
    return null;
  }
  const t = title.trim();
  if (t.length === 0 || t.length > ADMIN_EDIT_TITLE_MAX) return null;
  if (summary.length > ADMIN_EDIT_SUMMARY_MAX) return null;
  if (contentMd.length > REPORT_CONTENT_MAX) return null;
  return { title: t, summary, contentMd };
}

/** SHA-256 of the fields an admin started editing from. The server compares
 *  it with the current draft so an edit never silently overwrites changes
 *  the student saved in the meantime. Web Crypto: works in the browser and
 *  in Node. */
export async function reportEditFingerprint(r: AdminReportEdit): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([r.title, r.summary, r.contentMd]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
