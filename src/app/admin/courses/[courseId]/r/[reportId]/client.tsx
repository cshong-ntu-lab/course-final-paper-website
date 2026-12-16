"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import * as React from "react";

import { adminRemoveArtifactAction, adminSaveReportAction } from "@/actions/adminReport";
import { publishReportAction, withdrawReportAction } from "@/actions/publish";
import {
  ADMIN_EDIT_SUMMARY_MAX,
  ADMIN_EDIT_TITLE_MAX,
  reportEditFingerprint,
} from "@/lib/adminReportEdit";
import {
  ARTIFACT_MAX_BYTES,
  type ArtifactBlock,
  isHtmlFile,
  listArtifactBlocks,
} from "@/lib/markdown/artifactBlock";
import { MarkdownRenderer } from "@/lib/markdown/Renderer";
import { Button } from "@/components/ui/button";
import { StatusTag } from "@/components/ui/StatusTag";
import type { ReportStatus } from "@/lib/types";
import { diffViewerStyles } from "@/lib/diff-viewer-theme";

const ReactDiffViewer = dynamic(() => import("react-diff-viewer-continued"), { ssr: false });

type Tab = "latest" | "diff" | "history" | "edit";
type DiffMode = "source" | "rendered";

interface SnapshotSummary {
  id: string;
  type?: "publish" | "withdraw";
  title: string;
  author: string;
  contentMd: string;
  publishedAtMs: number;
  publishedBy: string;
}

interface Props {
  reportId: string;
  report: {
    title: string;
    author: string;
    summary: string;
    contentMd: string;
    updatedAtMs: number;
    publishedAtMs: number | null;
    hasNewChanges: boolean;
    status: ReportStatus;
  };
  latestSnapshotContentMd: string | null;
  snapshots: SnapshotSummary[];
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString("zh-TW", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

const EMBED_ERRORS: Record<string, string> = {
  not_html: "只能上傳 .html 檔。",
  too_large: "檔案超過 10MB。",
  content_too_long: "報告內文已達長度上限，無法再嵌入。",
  forbidden: "只有管理員可以嵌入。",
  report_not_found: "找不到這份報告。",
};

const SAVE_ERRORS: Record<string, string> = {
  invalid_input: "標題不可空白；標題最多 120 字、摘要最多 400 字。",
  conflict: "同學剛剛修改過這份報告。請重新整理頁面，看過最新內容後再編輯。",
  forbidden: "只有管理員可以編輯。",
  not_found: "找不到這份報告。",
};

function relativeTime(ms: number): string {
  const secs = Math.floor((Date.now() - ms) / 1000);
  if (secs < 60) return "剛剛";
  if (secs < 3600) return `${Math.floor(secs / 60)} 分鐘前`;
  if (secs < 86400) return `${Math.floor(secs / 3600)} 小時前`;
  return `${Math.floor(secs / 86400)} 天前`;
}

export function ReportReviewClient({
  reportId,
  report,
  latestSnapshotContentMd,
  snapshots,
}: Props) {
  const [snapshotMd, setSnapshotMd] = React.useState(latestSnapshotContentMd);
  const [hasNewChanges, setHasNewChanges] = React.useState(report.hasNewChanges);
  const hasPreviousPublish = snapshotMd !== null;
  const defaultTab: Tab = hasPreviousPublish && report.hasNewChanges ? "diff" : "latest";

  const [tab, setTab] = React.useState<Tab>(defaultTab);
  const [diffMode, setDiffMode] = React.useState<DiffMode>("source");
  const [selectedSnapshotId, setSelectedSnapshotId] = React.useState<string | null>(null);
  const [publishOpen, setPublishOpen] = React.useState(false);
  const [withdrawOpen, setWithdrawOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [toast, setToast] = React.useState<string | null>(null);
  const [currentStatus, setCurrentStatus] = React.useState(report.status);
  const [contentMd, setContentMd] = React.useState(report.contentMd);
  const [title, setTitle] = React.useState(report.title);
  const [summary, setSummary] = React.useState(report.summary);
  // Edit-tab working copy; `editBase` is what the edit started from, so the
  // server can refuse the save if the student changed the draft meanwhile.
  const [editBase, setEditBase] = React.useState<{
    title: string;
    summary: string;
    contentMd: string;
  } | null>(null);
  const [editTitle, setEditTitle] = React.useState("");
  const [editSummary, setEditSummary] = React.useState("");
  const [editContent, setEditContent] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [removeTarget, setRemoveTarget] = React.useState<ArtifactBlock | null>(null);
  const [removing, setRemoving] = React.useState(false);
  const embeddedPages = React.useMemo(() => listArtifactBlocks(contentMd), [contentMd]);
  const [embedding, setEmbedding] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const router = useRouter();

  function showToast(msg: string, ms = 3000) {
    setToast(msg);
    setTimeout(() => setToast(null), ms);
  }

  function markDraftChanged(newHasNewChanges: boolean) {
    if (snapshotMd === null) return;
    setHasNewChanges(newHasNewChanges);
    if (!newHasNewChanges) return;
    setCurrentStatus((s) =>
      s === "published" ? "published-new" : s === "admin-withdrawn" ? "admin-withdrawn-new" : s,
    );
  }

  const editDirty =
    editBase !== null &&
    (editTitle !== editBase.title ||
      editSummary !== editBase.summary ||
      editContent !== editBase.contentMd);

  function startEdit() {
    setEditBase({ title, summary, contentMd });
    setEditTitle(title);
    setEditSummary(summary);
    setEditContent(contentMd);
    setTab("edit");
  }

  function leaveEdit(next: Tab) {
    if (editDirty && !window.confirm("尚未儲存的修改會遺失，確定離開？")) return;
    setEditBase(null);
    setTab(next);
  }

  async function handleSaveEdit() {
    if (!editBase) return;
    setSaving(true);
    try {
      const result = await adminSaveReportAction(
        reportId,
        { title: editTitle, summary: editSummary, contentMd: editContent },
        await reportEditFingerprint(editBase),
      );
      if (!result.ok) {
        showToast(SAVE_ERRORS[result.error] ?? "儲存失敗，請稍後再試。", 6000);
        return;
      }
      setTitle(result.title);
      setSummary(result.summary);
      setContentMd(result.contentMd);
      markDraftChanged(result.hasNewChanges);
      setEditBase(null);
      setTab("latest");
      showToast("已儲存到同學的草稿。按「發布新版本」才會公開。", 6000);
      router.refresh();
    } catch {
      showToast("儲存失敗，請稍後再試。");
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveArtifact() {
    if (!removeTarget) return;
    setRemoving(true);
    try {
      const result = await adminRemoveArtifactAction(reportId, removeTarget.url);
      if (!result.ok) {
        showToast("移除失敗，請稍後再試。");
        return;
      }
      setContentMd(result.contentMd);
      markDraftChanged(result.hasNewChanges);
      setRemoveTarget(null);
      showToast(
        snapshotMd !== null ? "已從草稿移除。按「發布新版本」後公開頁才會拿掉。" : "已從草稿移除。",
        6000,
      );
      router.refresh();
    } catch {
      showToast("移除失敗，請稍後再試。");
    } finally {
      setRemoving(false);
    }
  }

  async function handleEmbedFile(file: File) {
    if (!isHtmlFile(file)) return showToast(EMBED_ERRORS.not_html!);
    if (file.size > ARTIFACT_MAX_BYTES) return showToast(EMBED_ERRORS.too_large!);

    const body = new FormData();
    body.set("reportId", reportId);
    body.set("file", file);
    setEmbedding(true);
    try {
      const res = await fetch("/api/admin/artifacts", { method: "POST", body });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        contentMd?: string;
      };
      if (!res.ok || !data.ok || typeof data.contentMd !== "string") {
        showToast(EMBED_ERRORS[data.error ?? ""] ?? "嵌入失敗，請稍後再試。");
        return;
      }
      setContentMd(data.contentMd);
      markDraftChanged(data.contentMd !== snapshotMd);
      setTab("latest");
      showToast("已嵌入文末。確認無誤後請按「發布新版本」才會公開。", 6000);
      router.refresh();
    } catch {
      showToast("嵌入失敗，請稍後再試。");
    } finally {
      setEmbedding(false);
    }
  }

  async function handlePublish() {
    setPending(true);
    const result = await publishReportAction(reportId);
    setPending(false);
    setPublishOpen(false);
    if (result.ok) {
      setCurrentStatus("published");
      setHasNewChanges(false);
      setSnapshotMd(contentMd);
      showToast("已發布");
    } else {
      showToast("發布失敗，請稍後再試。");
    }
  }

  async function handleWithdraw() {
    setPending(true);
    const result = await withdrawReportAction(reportId);
    setPending(false);
    setWithdrawOpen(false);
    if (result.ok) {
      setCurrentStatus("admin-withdrawn");
      showToast("已撤下報告");
    } else {
      showToast("操作失敗，請稍後再試。");
    }
  }

  const tabCls = (t: Tab) =>
    `py-2.5 px-0 text-sm font-medium border-b-2 rounded-none transition-colors cursor-pointer ${
      tab === t
        ? "text-foreground border-accent"
        : "text-muted border-transparent hover:text-foreground"
    }`;

  const isWithdrawn =
    currentStatus === "admin-withdrawn" ||
    currentStatus === "admin-withdrawn-new" ||
    currentStatus === "admin-withdrawn-new-review";
  const isPublished =
    currentStatus === "published" ||
    currentStatus === "published-new" ||
    currentStatus === "published-new-review";

  return (
    <>
      {/* Title + actions */}
      <div className="mb-5 flex items-start justify-between gap-6">
        <div>
          <div className="mb-1.5 flex items-center gap-2.5">
            <StatusTag kind={currentStatus} />
            {report.publishedAtMs && (
              <span className="text-xs text-subtle">
                · 上次發布 {formatDate(report.publishedAtMs)}
              </span>
            )}
            <span className="text-xs text-subtle">· {relativeTime(report.updatedAtMs)} 更新</span>
          </div>
          <h1 className="font-serif text-2xl font-semibold leading-tight tracking-tight">
            {title || "（未命名報告）"}
          </h1>
          <div className="mt-1.5 text-sm text-muted">作者　{report.author}</div>
        </div>
        <div className="flex shrink-0 gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".html,.htm,text/html"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleEmbedFile(f);
            }}
          />
          <Button
            variant="secondary"
            onClick={() => fileInputRef.current?.click()}
            disabled={embedding || tab === "edit"}
            title="上傳學生的單一 HTML 檔，嵌入在報告文末（只改草稿，發布後才公開）"
            type="button"
          >
            {embedding ? "上傳中…" : "嵌入互動網頁"}
          </Button>
          <Button
            variant="secondary"
            onClick={startEdit}
            disabled={tab === "edit"}
            title="修改同學的標題、摘要與內文（只改草稿，發布後才公開）"
            type="button"
          >
            編輯報告
          </Button>
          {(isPublished || isWithdrawn) && (
            <Button
              variant="destructive"
              onClick={() => setWithdrawOpen(true)}
              type="button"
              disabled={isWithdrawn}
            >
              {isWithdrawn ? "已撤下" : "撤下報告"}
            </Button>
          )}
          <Button onClick={() => setPublishOpen(true)} disabled={tab === "edit"} type="button">
            發布新版本
          </Button>
        </div>
      </div>

      {/* Embedded pages — remove one */}
      {tab !== "edit" && embeddedPages.length > 0 && (
        <div className="mb-5 rounded-md border border-border bg-surface">
          <div className="border-b border-border px-5 py-2.5 font-mono text-2xs uppercase tracking-[0.08em] text-subtle">
            嵌入的互動網頁（{embeddedPages.length}）
          </div>
          {embeddedPages.map((p) => (
            <div
              key={p.url}
              className="flex items-center justify-between gap-4 border-b border-border px-5 py-2.5 last:border-b-0"
            >
              <span className="truncate text-sm">{p.title}</span>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => setRemoveTarget(p)}
                type="button"
              >
                移除
              </Button>
            </div>
          ))}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-7 border-b border-border">
        <button className={tabCls("latest")} onClick={() => leaveEdit("latest")} type="button">
          Latest
        </button>
        <button className={tabCls("diff")} onClick={() => leaveEdit("diff")} type="button">
          Diff
          {hasNewChanges && (
            <span className="ml-1.5 inline-flex rounded border border-warning/40 bg-warning-soft px-1.5 py-0.5 font-mono text-2xs text-warning-fg">
              新
            </span>
          )}
        </button>
        <button className={tabCls("history")} onClick={() => leaveEdit("history")} type="button">
          History
        </button>
        {tab === "edit" && (
          <button className={tabCls("edit")} type="button">
            編輯中
          </button>
        )}
      </div>

      <div className="pt-5">
        {tab === "latest" && (
          <div className="rounded-md border border-border bg-surface p-6">
            <MarkdownRenderer content={contentMd} />
          </div>
        )}

        {tab === "edit" && (
          <div className="space-y-4">
            <p className="rounded-md border border-warning/40 bg-warning-soft px-4 py-2.5 text-sm text-warning-fg">
              修改會存到同學的草稿，同學下次打開編輯頁就會看到；按「發布新版本」後才會公開。請在同學沒有編輯時操作，避免互相覆蓋。
            </p>
            <div>
              <label htmlFor="admin-edit-title" className="mb-1.5 block text-sm font-medium">
                標題
              </label>
              <input
                id="admin-edit-title"
                value={editTitle}
                maxLength={ADMIN_EDIT_TITLE_MAX}
                onChange={(e) => setEditTitle(e.target.value)}
                className="border-border-strong bg-surface focus-visible:border-accent focus-visible:ring-accent-soft h-9 w-full rounded border px-3 text-sm focus-visible:ring-2 focus-visible:outline-none"
              />
            </div>
            <div>
              <label htmlFor="admin-edit-summary" className="mb-1.5 block text-sm font-medium">
                摘要
                <span className="ml-2 font-mono text-2xs text-subtle">
                  {editSummary.length} / {ADMIN_EDIT_SUMMARY_MAX}
                </span>
              </label>
              <textarea
                id="admin-edit-summary"
                value={editSummary}
                maxLength={ADMIN_EDIT_SUMMARY_MAX}
                onChange={(e) => setEditSummary(e.target.value)}
                rows={3}
                className="border-border-strong bg-surface focus-visible:border-accent focus-visible:ring-accent-soft w-full resize-y rounded border px-3 py-2 text-sm leading-relaxed focus-visible:ring-2 focus-visible:outline-none"
              />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <label htmlFor="admin-edit-content" className="mb-1.5 block text-sm font-medium">
                  內文（Markdown）
                </label>
                <textarea
                  id="admin-edit-content"
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  spellCheck={false}
                  className="border-border-strong bg-surface focus-visible:border-accent focus-visible:ring-accent-soft h-[70vh] w-full resize-y rounded border px-3 py-2 font-mono text-xs leading-relaxed focus-visible:ring-2 focus-visible:outline-none"
                />
              </div>
              <div>
                <div className="mb-1.5 text-sm font-medium">預覽</div>
                <div className="h-[70vh] overflow-y-auto rounded-md border border-border bg-surface p-6">
                  <MarkdownRenderer content={editContent} />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => leaveEdit("latest")}
                disabled={saving}
                type="button"
              >
                取消
              </Button>
              <Button onClick={handleSaveEdit} disabled={saving || !editDirty} type="button">
                {saving ? "儲存中…" : "儲存草稿"}
              </Button>
            </div>
          </div>
        )}

        {tab === "diff" && (
          <>
            {!hasPreviousPublish ? (
              <p className="text-sm text-muted">此報告尚未發布過，無法顯示 Diff。</p>
            ) : (
              <>
                {/* Source/Rendered toggle */}
                <div className="mb-4 flex gap-1">
                  {(["source", "rendered"] as DiffMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setDiffMode(m)}
                      className={`h-7 rounded border px-3 text-xs transition-colors ${
                        diffMode === m
                          ? "border-border-strong bg-canvas text-foreground"
                          : "border-transparent text-muted hover:text-foreground"
                      }`}
                    >
                      {m === "source" ? "Source" : "Rendered"}
                    </button>
                  ))}
                </div>

                <div className="overflow-hidden rounded-md border border-border">
                  <ReactDiffViewer
                    oldValue={snapshotMd ?? ""}
                    newValue={contentMd}
                    splitView={false}
                    useDarkTheme={false}
                    styles={diffViewerStyles}
                    hideLineNumbers={false}
                    renderContent={
                      diffMode === "rendered"
                        ? (src) => <MarkdownRenderer content={src} />
                        : undefined
                    }
                  />
                </div>
              </>
            )}
          </>
        )}

        {tab === "history" && (
          <>
            {snapshots.length === 0 ? (
              <p className="text-sm text-muted">尚無任何發布紀錄。</p>
            ) : (
              <>
                <div className="overflow-hidden rounded-md border border-border bg-surface">
                  <div className="grid grid-cols-[1fr_160px_24px] border-b border-border bg-canvas px-5 py-2.5 font-mono text-2xs uppercase tracking-[0.08em] text-subtle">
                    <div>版本</div>
                    <div className="text-right">時間</div>
                    <div />
                  </div>
                  {snapshots.map((s, i) => {
                    const selected = selectedSnapshotId === s.id;
                    const isWithdrawEntry = s.type === "withdraw";
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() =>
                          !isWithdrawEntry && setSelectedSnapshotId(selected ? null : s.id)
                        }
                        className={[
                          "grid w-full grid-cols-[1fr_160px_24px] items-center border-b border-border px-5 py-3.5 text-left last:border-b-0 transition-colors",
                          isWithdrawEntry
                            ? "cursor-default opacity-70"
                            : selected
                              ? "bg-accent/5"
                              : "hover:bg-canvas",
                        ].join(" ")}
                      >
                        <div>
                          {isWithdrawEntry ? (
                            <div className="flex items-center gap-2">
                              <span className="inline-flex items-center gap-1 rounded border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 font-mono text-2xs text-destructive">
                                撤下
                              </span>
                              <span className="text-xs text-subtle">管理員撤下報告</span>
                            </div>
                          ) : (
                            <>
                              <div className="font-serif text-sm font-medium">
                                {s.title || "（未命名）"}
                                {i === 0 && snapshots[0]?.type !== "withdraw" && (
                                  <span className="ml-2 font-mono text-2xs text-subtle">
                                    （最新）
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-subtle">{s.author}</div>
                            </>
                          )}
                        </div>
                        <div className="text-right text-xs text-subtle">
                          {formatDate(s.publishedAtMs)}
                        </div>
                        <div className="flex justify-end">
                          {!isWithdrawEntry && (
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              width="14"
                              height="14"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              className={`text-subtle transition-transform ${selected ? "rotate-180" : ""}`}
                            >
                              <path d="m6 9 6 6 6-6" />
                            </svg>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {(() => {
                  const sel = snapshots.find((s) => s.id === selectedSnapshotId);
                  if (!sel) return null;
                  return (
                    <div className="mt-4 rounded-md border border-border bg-surface">
                      <div className="flex items-baseline justify-between border-b border-border px-5 py-3">
                        <div className="font-serif text-sm font-semibold">
                          {sel.title || "（未命名）"}
                        </div>
                        <div className="text-xs text-subtle">
                          {sel.author} · 發布於 {formatDate(sel.publishedAtMs)}
                        </div>
                      </div>
                      <div className="p-6">
                        <MarkdownRenderer content={sel.contentMd} />
                      </div>
                    </div>
                  );
                })()}
              </>
            )}
          </>
        )}
      </div>

      {/* Publish confirmation dialog */}
      {publishOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
          <div className="w-full max-w-md rounded-lg border border-border bg-surface p-6 shadow-lg">
            <h2 className="font-serif text-xl font-semibold">發布新版本？</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              學生最新的草稿將取代目前的公開版本。已發布的舊版會保留在 History 中，可隨時參閱。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setPublishOpen(false)} type="button">
                取消
              </Button>
              <Button onClick={handlePublish} disabled={pending} type="button">
                {pending ? "發布中…" : "確認發布"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Remove embedded page dialog */}
      {removeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
          <div className="w-full max-w-md rounded-lg border border-border bg-surface p-6 shadow-lg">
            <h2 className="font-serif text-xl font-semibold text-destructive">移除互動網頁？</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              「{removeTarget.title}」會從同學的草稿中拿掉，上傳的 HTML 檔也會一併刪除。
              {snapshotMd !== null && "公開頁要等按「發布新版本」後才會更新。"}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => setRemoveTarget(null)}
                disabled={removing}
                type="button"
              >
                取消
              </Button>
              <Button
                variant="destructive"
                onClick={handleRemoveArtifact}
                disabled={removing}
                type="button"
              >
                {removing ? "移除中…" : "確認移除"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Withdraw confirmation dialog */}
      {withdrawOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
          <div className="w-full max-w-md rounded-lg border border-border bg-surface p-6 shadow-lg">
            <h2 className="font-serif text-xl font-semibold text-destructive">撤下報告？</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              此報告將從公開首頁下架，並標記為「已撤下」。學生看到的狀態為「未發布」。撤下紀錄會保存在
              History 中，可重新發布。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setWithdrawOpen(false)} type="button">
                取消
              </Button>
              <Button
                variant="destructive"
                onClick={handleWithdraw}
                disabled={pending}
                type="button"
              >
                {pending ? "處理中…" : "確認撤下"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 rounded-md bg-foreground px-4 py-2.5 text-sm text-background shadow-lg">
          {toast}
        </div>
      )}
    </>
  );
}
