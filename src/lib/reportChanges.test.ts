import { describe, expect, it } from "vitest";

import { computeHasNewChanges } from "./reportChanges";

const base = { contentMd: "a", publishedAt: null, hasNewChanges: false };

describe("computeHasNewChanges", () => {
  it("is false for a report that was never published", () => {
    expect(computeHasNewChanges(base, "b")).toBe(false);
  });

  it("compares against the published snapshot when present", () => {
    const pub = { ...base, publishedAt: 1, publishedContentMd: "a" };
    expect(computeHasNewChanges(pub, "b")).toBe(true);
    expect(computeHasNewChanges({ ...pub, contentMd: "b", hasNewChanges: true }, "a")).toBe(false);
  });

  it("treats an admin-withdrawn report as published", () => {
    const w = { ...base, adminWithdrawn: true, publishedContentMd: "a" };
    expect(computeHasNewChanges(w, "b")).toBe(true);
  });

  it("legacy reports keep the sticky flag", () => {
    const legacy = { ...base, publishedAt: 1 };
    expect(computeHasNewChanges(legacy, "a")).toBe(false);
    expect(computeHasNewChanges(legacy, "b")).toBe(true);
    expect(computeHasNewChanges({ ...legacy, hasNewChanges: true }, "a")).toBe(true);
  });
});
