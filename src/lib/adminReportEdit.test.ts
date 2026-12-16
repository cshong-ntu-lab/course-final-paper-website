import { describe, expect, it } from "vitest";

import { reportEditFingerprint, validateAdminReportEdit } from "./adminReportEdit";

const ok = { title: "  標題  ", summary: "摘要", contentMd: "# 內文" };

describe("validateAdminReportEdit", () => {
  it("trims the title and keeps the rest as is", () => {
    expect(validateAdminReportEdit(ok)).toEqual({
      title: "標題",
      summary: "摘要",
      contentMd: "# 內文",
    });
  });

  it("allows an empty summary and body", () => {
    expect(validateAdminReportEdit({ title: "t", summary: "", contentMd: "" })).not.toBeNull();
  });

  it("rejects a blank or overlong title", () => {
    expect(validateAdminReportEdit({ ...ok, title: "   " })).toBeNull();
    expect(validateAdminReportEdit({ ...ok, title: "x".repeat(121) })).toBeNull();
  });

  it("rejects overlong summary or body", () => {
    expect(validateAdminReportEdit({ ...ok, summary: "x".repeat(401) })).toBeNull();
    expect(validateAdminReportEdit({ ...ok, contentMd: "x".repeat(200_001) })).toBeNull();
  });

  it("rejects missing or non-string fields", () => {
    expect(validateAdminReportEdit(null)).toBeNull();
    expect(validateAdminReportEdit({ title: "t", summary: "s" })).toBeNull();
    expect(validateAdminReportEdit({ title: 1, summary: "s", contentMd: "c" })).toBeNull();
  });
});

describe("reportEditFingerprint", () => {
  const r = { title: "t", summary: "s", contentMd: "c" };

  it("is stable for the same fields", async () => {
    expect(await reportEditFingerprint(r)).toBe(await reportEditFingerprint({ ...r }));
    expect(await reportEditFingerprint(r)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when any field changes", async () => {
    const base = await reportEditFingerprint(r);
    expect(await reportEditFingerprint({ ...r, title: "u" })).not.toBe(base);
    expect(await reportEditFingerprint({ ...r, summary: "u" })).not.toBe(base);
    expect(await reportEditFingerprint({ ...r, contentMd: "u" })).not.toBe(base);
  });

  it("does not confuse field boundaries", async () => {
    expect(await reportEditFingerprint({ title: "ab", summary: "", contentMd: "c" })).not.toBe(
      await reportEditFingerprint({ title: "a", summary: "b", contentMd: "c" }),
    );
  });
});
