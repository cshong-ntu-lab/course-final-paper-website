// One-off: replace the old fixed-outline template in existing reports with the
// current syntax-guide template (src/lib/reportTemplate.ts).
//
// Only reports whose contentMd is still an *untouched* legacy template and that
// have never been published are rewritten. Edited, custom, and published
// reports are listed but never modified.
//
// Usage (Node 24 strips the TypeScript types natively):
//   node scripts/migrate-report-template.mts            # dry run, no writes
//   node scripts/migrate-report-template.mts --apply    # write changes
//
// Credentials: Application Default Credentials (`gcloud auth
// application-default login`) or FIREBASE_ADMIN_PRIVATE_KEY_JSON (base64).
// Set FIRESTORE_EMULATOR_HOST to run against the emulator instead.

import { applicationDefault, cert, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

import { DEFAULT_REPORT_TEMPLATE_MD } from "../src/lib/reportTemplate.ts";
import { classifyReportContent, type TemplateStatus } from "../src/lib/reportTemplateMigration.ts";

const PROJECT_ID = "avid-factor-496115-d6";
const APPLY = process.argv.includes("--apply");

const b64 = process.env.FIREBASE_ADMIN_PRIVATE_KEY_JSON;
initializeApp({
  projectId: process.env.FIRESTORE_EMULATOR_HOST
    ? (process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "course-final-paper-website-demo")
    : PROJECT_ID,
  credential: process.env.FIRESTORE_EMULATOR_HOST
    ? undefined
    : b64
      ? cert(JSON.parse(Buffer.from(b64, "base64").toString("utf8")))
      : applicationDefault(),
});
const db = getFirestore();

const snap = await db.collection("reports").get();
const buckets: Record<TemplateStatus | "published_skip", string[]> = {
  untouched_legacy: [],
  published_skip: [],
  edited_legacy: [],
  current: [],
  empty: [],
  custom: [],
};

for (const doc of snap.docs) {
  const d = doc.data();
  const status = classifyReportContent(d.contentMd);
  const label = `${doc.id}  (${d.author ?? "?"} / ${d.title ?? "?"})`;
  if (status === "untouched_legacy" && d.publishedAt) buckets.published_skip.push(label);
  else buckets[status].push(label);
}

const describe: Record<keyof typeof buckets, string> = {
  untouched_legacy: "untouched old template → WILL BE REPLACED",
  published_skip: "untouched old template but published → skipped",
  edited_legacy: "edited from old template → skipped (has student writing)",
  current: "already new template",
  empty: "empty content → skipped",
  custom: "own content → skipped",
};
console.log(`Scanned ${snap.size} reports in ${PROJECT_ID}${APPLY ? "" : " (dry run)"}\n`);
for (const [k, list] of Object.entries(buckets) as [keyof typeof buckets, string[]][]) {
  console.log(`${describe[k]}: ${list.length}`);
  if (k !== "custom" && k !== "current") for (const l of list) console.log(`  - ${l}`);
}

const targets = snap.docs.filter(
  (doc) => classifyReportContent(doc.data().contentMd) === "untouched_legacy" && !doc.data().publishedAt,
);

if (!APPLY) {
  console.log(`\nDry run: ${targets.length} report(s) would be updated. Re-run with --apply.`);
  process.exit(0);
}

// Firestore batches cap at 500 writes.
for (let i = 0; i < targets.length; i += 400) {
  const batch = db.batch();
  for (const doc of targets.slice(i, i + 400)) {
    batch.update(doc.ref, {
      contentMd: DEFAULT_REPORT_TEMPLATE_MD,
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
}
console.log(`\nUpdated ${targets.length} report(s).`);
