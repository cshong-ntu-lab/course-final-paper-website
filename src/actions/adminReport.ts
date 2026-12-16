"use server";

// Admin-only: edit a student's report draft (title / summary / body) — for
// students who forgot to put parts of their work up. Only the draft changes;
// the public page keeps the last published snapshot until an admin presses
// 發布新版本.

import { FieldValue } from "firebase-admin/firestore";

import { reportEditFingerprint, validateAdminReportEdit } from "@/lib/adminReportEdit";
import { getFirebaseAdmin } from "@/lib/firebase/admin";
import { removeArtifactBlocks } from "@/lib/markdown/artifactBlock";
import { reportConverter } from "@/lib/firestore/converters";
import { computeHasNewChanges } from "@/lib/reportChanges";
import { getCurrentUser } from "@/lib/server/auth";
import { syncReportToDrive } from "@/lib/server/drive";
import { deleteStorageObject } from "@/lib/server/storage";
import type { Report } from "@/lib/types";

export type AdminSaveReportResult =
  | { ok: true; title: string; summary: string; contentMd: string; hasNewChanges: boolean }
  | { ok: false; error: "forbidden" | "not_found" | "invalid_input" | "conflict" | "internal" };

export async function adminSaveReportAction(
  reportId: string,
  edit: { title: string; summary: string; contentMd: string },
  baseFingerprint: string,
): Promise<AdminSaveReportResult> {
  const u = await getCurrentUser();
  if (!u || u.role !== "admin") return { ok: false, error: "forbidden" };

  const validated = validateAdminReportEdit(edit);
  if (!validated || typeof reportId !== "string" || typeof baseFingerprint !== "string") {
    return { ok: false, error: "invalid_input" };
  }

  const { db } = getFirebaseAdmin();
  const ref = db.collection("reports").withConverter(reportConverter).doc(reportId);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data();
      if (!snap.exists || !data) return { ok: false as const, error: "not_found" as const };

      const current = await reportEditFingerprint({
        // Same defaults as the review page, so legacy docs missing a field
        // still match what the admin saw.
        title: data.title ?? "",
        summary: data.summary ?? "",
        contentMd: data.contentMd ?? "",
      });
      if (current !== baseFingerprint) return { ok: false as const, error: "conflict" as const };

      const hasNewChanges = computeHasNewChanges(data, validated.contentMd);
      tx.set(
        ref,
        {
          ...validated,
          hasNewChanges,
          updatedAt: FieldValue.serverTimestamp() as unknown as Report["updatedAt"],
        } as Partial<Report> as Report,
        { merge: true },
      );
      return { ok: true as const, hasNewChanges };
    });

    if (!result.ok) return result;
    void syncReportToDrive(reportId).catch((err) =>
      console.error("[drive-sync] adminSaveReport failed", { reportId, err }),
    );
    return { ok: true, ...validated, hasNewChanges: result.hasNewChanges };
  } catch (err) {
    console.error("[adminSaveReportAction] failed", { reportId, err });
    return { ok: false, error: "internal" };
  }
}

export type AdminRemoveArtifactResult =
  | { ok: true; contentMd: string; hasNewChanges: boolean }
  | { ok: false; error: "forbidden" | "not_found" | "invalid_input" | "internal" };

/** Remove an embedded page (every ```artifact block pointing at `url`) from
 *  a student's draft, and delete the uploaded file if it belongs to this
 *  report. Like other admin edits, the public page changes after 發布新版本. */
export async function adminRemoveArtifactAction(
  reportId: string,
  url: string,
): Promise<AdminRemoveArtifactResult> {
  const u = await getCurrentUser();
  if (!u || u.role !== "admin") return { ok: false, error: "forbidden" };
  if (typeof reportId !== "string" || typeof url !== "string" || !url) {
    return { ok: false, error: "invalid_input" };
  }

  const { db } = getFirebaseAdmin();
  const ref = db.collection("reports").withConverter(reportConverter).doc(reportId);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data();
      if (!snap.exists || !data) return { ok: false as const, error: "not_found" as const };

      const contentMd = removeArtifactBlocks(data.contentMd ?? "", url);
      const hasNewChanges = computeHasNewChanges(data, contentMd);
      tx.set(
        ref,
        {
          contentMd,
          hasNewChanges,
          updatedAt: FieldValue.serverTimestamp() as unknown as Report["updatedAt"],
        } as Partial<Report> as Report,
        { merge: true },
      );
      return { ok: true as const, contentMd, hasNewChanges };
    });
    if (!result.ok) return result;

    // Delete the file only if it is one of this report's uploads; a URL that
    // was pasted from elsewhere just loses its block.
    const uploads = await ref.collection("uploads").where("downloadURL", "==", url).get();
    for (const doc of uploads.docs) {
      const storagePath = (doc.data() as { storagePath?: string }).storagePath;
      if (storagePath?.startsWith(`reports/${reportId}/`)) {
        await deleteStorageObject(storagePath).catch((err) =>
          console.error("[adminRemoveArtifact] storage delete failed", { storagePath, err }),
        );
      }
      await doc.ref.delete();
    }

    void syncReportToDrive(reportId).catch((err) =>
      console.error("[drive-sync] adminRemoveArtifact failed", { reportId, err }),
    );
    return result;
  } catch (err) {
    console.error("[adminRemoveArtifactAction] failed", { reportId, err });
    return { ok: false, error: "internal" };
  }
}
