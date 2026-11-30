// Classifies an existing report's markdown against every default template the
// site has ever shipped, so a one-off migration can swap untouched copies for
// the current DEFAULT_REPORT_TEMPLATE_MD without overwriting student writing.
// Used by scripts/migrate-report-template.mts.

import { DEFAULT_REPORT_TEMPLATE_MD } from "./reportTemplate.ts";

/** Fixed-outline templates that earlier versions of reportTemplate.ts assigned. */
export const LEGACY_REPORT_TEMPLATES_MD: readonly string[] = [
  // 797d604 (Phase 2) — included a 摘要 section.
  `## 摘要

（請在此撰寫 100–300 字的摘要，說明你的研究問題、方法與主要發現。）

## 一、研究問題與動機

（為什麼這個問題值得研究？對社會學討論有何意義？）

## 二、文獻回顧

（與你研究問題相關的既有理論與研究。）

## 三、研究方法

（質性 / 量化、田野 / 訪談 / 文獻分析、樣本與資料蒐集方式。）

## 四、研究發現與分析

（資料的呈現與詮釋。）

## 五、討論與結論

（回應研究問題、與既有文獻對話、研究限制與未來方向。）

## 參考文獻

- 作者（年份）。〈篇名〉。《期刊》, 卷(期), 頁碼。
`,
  // 7f8e788 (reader v2) — 摘要 moved to the summary field.
  `## 一、研究問題與動機

（為什麼這個問題值得研究？對社會學討論有何意義？）

## 二、文獻回顧

（與你研究問題相關的既有理論與研究。）

## 三、研究方法

（質性 / 量化、田野 / 訪談 / 文獻分析、樣本與資料蒐集方式。）

## 四、研究發現與分析

（資料的呈現與詮釋。）

## 五、討論與結論

（回應研究問題、與既有文獻對話、研究限制與未來方向。）

## 參考文獻

- 作者（年份）。〈篇名〉。《期刊》, 卷(期), 頁碼。
`,
];

/** Placeholder lines unique to the legacy templates; any hit means the author started from one. */
const LEGACY_MARKERS = [
  "（為什麼這個問題值得研究？對社會學討論有何意義？）",
  "（與你研究問題相關的既有理論與研究。）",
  "（質性 / 量化、田野 / 訪談 / 文獻分析、樣本與資料蒐集方式。）",
  "（資料的呈現與詮釋。）",
  "（回應研究問題、與既有文獻對話、研究限制與未來方向。）",
];

export type TemplateStatus =
  /** Already the current template — nothing to do. */
  | "current"
  /** Byte-for-byte (modulo whitespace/line endings) an old template — safe to replace. */
  | "untouched_legacy"
  /** Built on an old template but edited — replacing would destroy writing. */
  | "edited_legacy"
  /** Empty contentMd. */
  | "empty"
  /** Anything else: the author wrote their own content. */
  | "custom";

function normalize(md: string): string {
  return md
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .trim();
}

const CURRENT = normalize(DEFAULT_REPORT_TEMPLATE_MD);
const LEGACY = LEGACY_REPORT_TEMPLATES_MD.map(normalize);

export function classifyReportContent(contentMd: string | null | undefined): TemplateStatus {
  const md = normalize(contentMd ?? "");
  if (md === "") return "empty";
  if (md === CURRENT) return "current";
  if (LEGACY.includes(md)) return "untouched_legacy";
  if (LEGACY_MARKERS.some((m) => md.includes(m))) return "edited_legacy";
  return "custom";
}
