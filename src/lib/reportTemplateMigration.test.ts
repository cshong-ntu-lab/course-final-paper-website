import { describe, expect, it } from "vitest";

import { DEFAULT_REPORT_TEMPLATE_MD } from "@/lib/reportTemplate";
import { classifyReportContent, LEGACY_REPORT_TEMPLATES_MD } from "@/lib/reportTemplateMigration";

describe("classifyReportContent", () => {
  it("recognises the current template", () => {
    expect(classifyReportContent(DEFAULT_REPORT_TEMPLATE_MD)).toBe("current");
  });

  it("recognises every untouched legacy template", () => {
    for (const t of LEGACY_REPORT_TEMPLATES_MD) {
      expect(classifyReportContent(t)).toBe("untouched_legacy");
    }
  });

  it("ignores CRLF line endings and trailing whitespace", () => {
    const t = LEGACY_REPORT_TEMPLATES_MD[1]!.replace(/\n/g, "  \r\n") + "\n\n";
    expect(classifyReportContent(t)).toBe("untouched_legacy");
  });

  it("flags an edited legacy template so it is not overwritten", () => {
    const t = LEGACY_REPORT_TEMPLATES_MD[1]!.replace(
      "（資料的呈現與詮釋。）",
      "我訪談了十二位受訪者，發現……",
    );
    expect(classifyReportContent(t)).toBe("edited_legacy");
  });

  it("treats original writing as custom", () => {
    expect(classifyReportContent("## 我的研究\n\n內容")).toBe("custom");
  });

  it("treats missing or blank content as empty", () => {
    expect(classifyReportContent(undefined)).toBe("empty");
    expect(classifyReportContent("  \n ")).toBe("empty");
  });
});
