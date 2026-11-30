// Hardcoded default markdown template assigned to a student's report on
// first enrollment. Edit this file to change the global template (per
// tasks/plan.md §19 — per-course templates are out of MVP scope).
//
// The template imposes no section structure — it only demonstrates the
// markdown syntax the renderer supports, so students can delete it and write
// their own outline. No abstract example: the abstract is written once, in
// the editor's summary field (docs/design-v2.md §3.2, D9).

export const DEFAULT_REPORT_TEMPLATE_MD = `> 這是一份語法示範，不是固定格式。章節要怎麼分、叫什麼名字都由你決定；看完示範後可以把這些內容全部刪掉，換成你自己的文章。

## 大標題

在一行開頭打 \`## \`（兩個井號加一個空格）就是大標題，會出現在文章右側的目錄裡。

### 小標題

打 \`### \`（三個井號）是小標題，放在大標題底下，用來再細分段落。

## 文字

一般的段落直接打字就可以。按一次 Enter 會換行，空一行則會開始新的段落。

文字可以 **加粗**、*斜體*，或是 ~~刪除線~~。
連結的寫法：[臺大社會學系](https://www.sociology.ntu.edu.tw/)

> 開頭打 \`> \` 會變成引言，適合放受訪者的話或重要引文。

## 清單

- 項目符號用 \`- \` 開頭
- 第二點
  - 前面空兩格就是下一層

1. 編號清單用 \`1. \` 開頭
2. 第二點

## 圖片

先在左側「檔案」上傳圖片，再按「插入」，就會在游標位置放進像下面這樣的一行。引號裡的文字會成為圖片下方的說明：

\`\`\`text
![圖片的替代文字](圖片網址 "圖 1：圖片說明")
\`\`\`

## 表格

| 欄位一 | 欄位二 | 欄位三 |
| ------ | ------ | ------ |
| 內容   | 內容   | 內容   |
| 內容   | 內容   | 內容   |

## 數學式

行內公式用一個錢字號包起來，例如 $\\bar{x} = \\frac{1}{n}\\sum x_i$；獨立一行的公式用兩個錢字號：

$$
y = \\beta_0 + \\beta_1 x + \\varepsilon
$$

## 程式碼

\`\`\`python
import pandas as pd
df = pd.read_csv("data.csv")
\`\`\`

## 影片與社群貼文

把 YouTube、Instagram、Facebook 或 Threads 的網址單獨放在一行，就會自動嵌入（網址前後不要有其他文字）。例如：

\`\`\`text
https://www.youtube.com/watch?v=影片代碼
\`\`\`

## 參考文獻

- 作者（年份）。〈篇名〉。《期刊》，卷(期)，頁碼。
- Author, A. (Year). Title of the article. *Journal*, *Volume*(Issue), pages.
`;
