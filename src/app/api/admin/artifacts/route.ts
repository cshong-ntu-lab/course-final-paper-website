// Admin-only: upload a single-file HTML page on a student's behalf and embed
// it at the end of their report draft (docs/html-artifact-embed.md §6).
//
// Students upload through the Web SDK, where storage.rules only lets them
// write under their own uid. An admin can't do that for someone else, so the
// bytes come here and the Admin SDK writes them to the same place a student
// upload would land: reports/{reportId}/{studentUid}/{uploadId}_{name}. The
// result is indistinguishable from the student's own upload — it shows up in
// their 檔案資源 and they can move or delete it.
//
// This only edits the draft. The public page keeps showing the last published
// snapshot until an admin presses 發布新版本.
//
// A Route Handler rather than a Server Action: Server Actions cap request
// bodies at 1 MB, and student pages run larger.

import { randomUUID } from "node:crypto";

import { FieldValue } from "firebase-admin/firestore";
import { NextResponse } from "next/server";

import { getFirebaseAdmin } from "@/lib/firebase/admin";
import { reportConverter } from "@/lib/firestore/converters";
import {
  ARTIFACT_MAX_BYTES,
  appendArtifactBlock,
  artifactMarkdown,
  artifactStorageFilename,
  extractHtmlTitle,
  isHtmlFile,
  storageDownloadUrl,
} from "@/lib/markdown/artifactBlock";
import { computeHasNewChanges, REPORT_CONTENT_MAX } from "@/lib/reportChanges";
import { getCurrentUser } from "@/lib/server/auth";
import { syncReportToDrive } from "@/lib/server/drive";
import { deleteStorageObject } from "@/lib/server/storage";
import type { Report } from "@/lib/types";

const TITLE_MAX = 120;

type ErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "invalid_body"
  | "not_html"
  | "too_large"
  | "report_not_found"
  | "content_too_long"
  | "internal";

function fail(error: ErrorCode, status: number) {
  return NextResponse.json({ ok: false, error }, { status });
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("unauthenticated", 401);
  if (user.role !== "admin") return fail("forbidden", 403);

  const form = await req.formData().catch(() => null);
  const reportId = form?.get("reportId");
  const file = form?.get("file");
  const rawTitle = form?.get("title");
  if (typeof reportId !== "string" || !reportId || !(file instanceof File)) {
    return fail("invalid_body", 400);
  }
  if (!isHtmlFile(file)) return fail("not_html", 400);
  if (file.size === 0 || file.size > ARTIFACT_MAX_BYTES) return fail("too_large", 400);

  const { db, storage } = getFirebaseAdmin();
  const reportRef = db.collection("reports").withConverter(reportConverter).doc(reportId);
  const reportSnap = await reportRef.get();
  const report = reportSnap.data();
  if (!reportSnap.exists || !report) return fail("report_not_found", 404);

  const bytes = Buffer.from(await file.arrayBuffer());
  const title =
    (typeof rawTitle === "string" ? rawTitle.trim().slice(0, TITLE_MAX) : "") ||
    extractHtmlTitle(bytes.toString("utf8"))?.slice(0, TITLE_MAX) ||
    file.name.replace(/\.html?$/i, "");

  const uploadId = randomUUID();
  const storagePath = `reports/${reportId}/${report.uid}/${uploadId}_${artifactStorageFilename(file.name)}`;
  const token = randomUUID();
  const bucket = storage.bucket();

  try {
    // Same metadata as a Web SDK upload: served as a download so the raw URL
    // never renders the page (storage.rules / ArtifactFrame §3.2), plus a
    // download token so the URL works like getDownloadURL's.
    await bucket.file(storagePath).save(bytes, {
      resumable: false,
      contentType: "text/html",
      metadata: {
        contentDisposition: "attachment",
        metadata: { firebaseStorageDownloadTokens: token },
      },
    });
  } catch (err) {
    console.error("[admin-artifact] storage write failed", { reportId, err });
    return fail("internal", 500);
  }

  const downloadUrl = storageDownloadUrl({
    bucket: bucket.name,
    path: storagePath,
    token,
    emulatorHost: process.env.FIREBASE_STORAGE_EMULATOR_HOST,
  });
  const block = artifactMarkdown({ url: downloadUrl, title });

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(reportRef);
      const data = snap.data();
      if (!snap.exists || !data) return { ok: false as const, error: "report_not_found" as const };

      const contentMd = appendArtifactBlock(data.contentMd, block);
      if (contentMd.length > REPORT_CONTENT_MAX) {
        return { ok: false as const, error: "content_too_long" as const };
      }

      tx.set(
        reportRef,
        {
          contentMd,
          hasNewChanges: computeHasNewChanges(data, contentMd),
          updatedAt: FieldValue.serverTimestamp() as unknown as Report["updatedAt"],
        } as Partial<Report> as Report,
        { merge: true },
      );
      tx.set(reportRef.collection("uploads").doc(uploadId), {
        filename: file.name,
        storagePath,
        downloadURL: downloadUrl,
        sizeBytes: file.size,
        contentType: "text/html",
        uploadedAt: FieldValue.serverTimestamp(),
        uploadedBy: user.uid,
      });
      return { ok: true as const, contentMd };
    });

    if (!result.ok) {
      await deleteStorageObject(storagePath).catch(() => undefined);
      return fail(result.error, result.error === "report_not_found" ? 404 : 400);
    }

    void syncReportToDrive(reportId).catch((err) =>
      console.error("[drive-sync] admin artifact embed failed", { reportId, err }),
    );
    return NextResponse.json({ ok: true, contentMd: result.contentMd, title });
  } catch (err) {
    console.error("[admin-artifact] report update failed", { reportId, err });
    await deleteStorageObject(storagePath).catch(() => undefined);
    return fail("internal", 500);
  }
}
