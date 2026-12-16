import { describe, expect, it } from "vitest";

import {
  appendArtifactBlock,
  artifactMarkdown,
  artifactStorageFilename,
  extractHtmlTitle,
  findRelativeAssetRefs,
  isAllowedArtifactUrl,
  isHtmlFile,
  listArtifactBlocks,
  parseArtifactBlock,
  removeArtifactBlocks,
  storageDownloadUrl,
} from "./artifactBlock";

const BUCKET = "demo.firebasestorage.app";
const URL_OK = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/reports%2Fr1%2Fu1%2Fabc_page.html?alt=media&token=t`;

describe("parseArtifactBlock", () => {
  it("parses url, title and ratio", () => {
    expect(parseArtifactBlock(`${URL_OK}\ntitle: 勝者為王\nratio: 4:3\n`)).toEqual({
      url: URL_OK,
      title: "勝者為王",
      ratio: "4:3",
    });
  });

  it("defaults title and ratio", () => {
    expect(parseArtifactBlock(`\n  ${URL_OK}  \n`)).toEqual({
      url: URL_OK,
      title: "互動網頁",
      ratio: "16:9",
    });
  });

  it("falls back on an unknown ratio and ignores unknown keys", () => {
    const b = parseArtifactBlock(`${URL_OK}\nratio: 21:9\nfoo: bar`);
    expect(b?.ratio).toBe("16:9");
  });

  it("keeps colons inside the title", () => {
    expect(parseArtifactBlock(`${URL_OK}\ntitle: 第一章：開始`)?.title).toBe("第一章：開始");
  });

  it("rejects a block without a URL first", () => {
    expect(parseArtifactBlock("title: x")).toBeNull();
    expect(parseArtifactBlock("")).toBeNull();
  });
});

describe("artifactMarkdown", () => {
  it("round-trips through parseArtifactBlock", () => {
    const md = artifactMarkdown({ url: URL_OK, title: "A\nB `c`", ratio: "9:16" });
    const body = md.split("\n").slice(1, -1).join("\n");
    expect(md.startsWith("```artifact\n")).toBe(true);
    expect(parseArtifactBlock(body)).toEqual({ url: URL_OK, title: "A B 'c'", ratio: "9:16" });
  });
});

describe("removeArtifactBlocks", () => {
  it("removes only blocks pointing at the URL", () => {
    const other = URL_OK.replace("abc_page", "other");
    const md = [
      "intro",
      artifactMarkdown({ url: URL_OK }),
      "middle",
      artifactMarkdown({ url: other }),
      "end",
    ].join("\n");
    const out = removeArtifactBlocks(md, URL_OK);
    expect(out).not.toContain("abc_page");
    expect(out).toContain(other);
    expect(out.startsWith("intro\nmiddle\n")).toBe(true);
  });

  it("leaves other fenced blocks alone", () => {
    const md = "```js\nconst a = 1;\n```\n";
    expect(removeArtifactBlocks(md, URL_OK)).toBe(md);
  });
});

describe("isAllowedArtifactUrl", () => {
  it("accepts an HTML file under reports/ in our bucket", () => {
    expect(isAllowedArtifactUrl(URL_OK, BUCKET)).toBe(true);
  });

  it("accepts the storage emulator", () => {
    const u = `http://127.0.0.1:9199/v0/b/${BUCKET}/o/reports%2Fr%2Fu%2Fx.htm?alt=media`;
    expect(isAllowedArtifactUrl(u, BUCKET)).toBe(true);
  });

  it("rejects other buckets, hosts, paths and file types", () => {
    expect(isAllowedArtifactUrl(URL_OK.replace(BUCKET, "evil.appspot.com"), BUCKET)).toBe(false);
    expect(isAllowedArtifactUrl("https://example.com/page.html", BUCKET)).toBe(false);
    expect(isAllowedArtifactUrl(URL_OK.replace("reports%2F", "avatars%2F"), BUCKET)).toBe(false);
    expect(isAllowedArtifactUrl(URL_OK.replace(".html", ".png"), BUCKET)).toBe(false);
    expect(isAllowedArtifactUrl(URL_OK.replace("https:", "http:"), BUCKET)).toBe(false);
    expect(isAllowedArtifactUrl(URL_OK.replace("r1", "..%2F.."), BUCKET)).toBe(false);
    expect(isAllowedArtifactUrl("not a url", BUCKET)).toBe(false);
  });
});

describe("isHtmlFile", () => {
  it("uses the type or, when the type is empty, the extension", () => {
    expect(isHtmlFile({ name: "a.html", type: "" })).toBe(true);
    expect(isHtmlFile({ name: "a.HTM", type: "" })).toBe(true);
    expect(isHtmlFile({ name: "a", type: "text/html" })).toBe(true);
    expect(isHtmlFile({ name: "a.png", type: "image/png" })).toBe(false);
  });
});

describe("extractHtmlTitle", () => {
  it("returns the trimmed title", () => {
    expect(extractHtmlTitle("<head><title>\n 勝者為王 \n</title></head>")).toBe("勝者為王");
  });

  it("returns null when missing or empty", () => {
    expect(extractHtmlTitle("<html></html>")).toBeNull();
    expect(extractHtmlTitle("<title>  </title>")).toBeNull();
  });
});

describe("findRelativeAssetRefs", () => {
  it("finds relative src, href and url() references", () => {
    const html = `
      <link rel="stylesheet" href="style.css">
      <img src='images/a.png'>
      <div style="background:url(bg.jpg)"></div>
      <img src="images/a.png">`;
    expect(findRelativeAssetRefs(html)).toEqual(["style.css", "images/a.png", "bg.jpg"]);
  });

  it("ignores absolute, data, anchor and template references", () => {
    const html = `
      <script src="https://cdn.example.com/x.js"></script>
      <img src="data:image/png;base64,AAAA">
      <a href="#top"></a><a href="mailto:a@b.c"></a>
      <img src="//cdn.example.com/a.png">
      <img src="\${item.src}">
      <svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(#grad)"/></svg>`;
    expect(findRelativeAssetRefs(html)).toEqual([]);
  });
});

describe("appendArtifactBlock", () => {
  const block = artifactMarkdown({ url: URL_OK, title: "互動" });

  it("adds the block after one blank line, trimming trailing whitespace", () => {
    expect(appendArtifactBlock("# 標題\n\n內文\n\n\n  ", block)).toBe(
      `# 標題\n\n內文\n\n${block}\n`,
    );
  });

  it("handles an empty report", () => {
    expect(appendArtifactBlock("", block)).toBe(`${block}\n`);
    expect(appendArtifactBlock(" \n", block)).toBe(`${block}\n`);
  });

  it("produces a block that parses back to the same url", () => {
    const md = appendArtifactBlock("內文", block);
    const body = /```artifact\n([\s\S]*?)```/.exec(md)?.[1] ?? "";
    expect(parseArtifactBlock(body)?.url).toBe(URL_OK);
  });
});

describe("artifactStorageFilename", () => {
  it("replaces non-ASCII and unsafe characters", () => {
    expect(artifactStorageFilename("張容慈.html")).toBe("page.html");
    expect(artifactStorageFilename("my page (v2).HTM")).toBe("my_page_v2.html");
  });

  it("always ends in .html", () => {
    expect(artifactStorageFilename("report")).toBe("report.html");
    expect(artifactStorageFilename("渡邊")).toBe("page.html");
  });
});

describe("storageDownloadUrl", () => {
  it("builds a URL that isAllowedArtifactUrl accepts", () => {
    const url = storageDownloadUrl({
      bucket: BUCKET,
      path: "reports/r1/u1/abc__.html",
      token: "t-1",
    });
    expect(url).toBe(
      `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/reports%2Fr1%2Fu1%2Fabc__.html?alt=media&token=t-1`,
    );
    expect(isAllowedArtifactUrl(url, BUCKET)).toBe(true);
  });

  it("uses the emulator host when given", () => {
    const url = storageDownloadUrl({
      bucket: BUCKET,
      path: "reports/r/u/x.html",
      token: "t",
      emulatorHost: "127.0.0.1:9199",
    });
    expect(url.startsWith("http://127.0.0.1:9199/v0/b/")).toBe(true);
    expect(isAllowedArtifactUrl(url, BUCKET)).toBe(true);
  });
});

describe("listArtifactBlocks", () => {
  const other = URL_OK.replace("abc_page", "xyz_page");
  const md = [
    "# 內文",
    artifactMarkdown({ url: URL_OK, title: "第一個" }),
    "中間",
    artifactMarkdown({ url: other, title: "第二個", ratio: "4:3" }),
    artifactMarkdown({ url: URL_OK, title: "重複" }),
    "```artifact\nnot-a-url\n```",
  ].join("\n\n");

  it("lists each embedded page once, in order", () => {
    expect(listArtifactBlocks(md)).toEqual([
      { url: URL_OK, title: "第一個", ratio: "16:9" },
      { url: other, title: "第二個", ratio: "4:3" },
    ]);
  });

  it("returns nothing when there are no blocks", () => {
    expect(listArtifactBlocks("# 只有文字")).toEqual([]);
  });

  it("agrees with removeArtifactBlocks", () => {
    expect(listArtifactBlocks(removeArtifactBlocks(md, URL_OK))).toEqual([
      { url: other, title: "第二個", ratio: "4:3" },
    ]);
  });
});
