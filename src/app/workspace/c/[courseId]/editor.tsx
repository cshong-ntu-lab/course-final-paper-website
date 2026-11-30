"use client";
// Student editor client wrapper — design.md §3.3 (E3 Focus Mode).
// - Three-pane shell (sidebar / source / preview), mode switcher in top bar
// - 30s-debounced autosave + Ctrl-S manual save + localStorage mirror
// - File upload UX is added in task F (this file leaves the slot open)

import { ArrowLeft, CircleHelp, PanelRight, RotateCcw } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { markEditorTourSeenAction } from "@/actions/profile";
import { getAllUsersForSearchAction, type UserSearchResult } from "@/actions/user";
import {
  saveReportDraftAction,
  setReviewRequestedAction,
  type SaveReportPatch,
} from "@/actions/report";
import { EditorTour } from "@/components/editor/EditorTour";
import { FilesSidebar, type UploadedFile } from "@/components/editor/FilesSidebar";
import { SaveStatusIndicator, type SaveState } from "@/components/editor/SaveStatusIndicator";
import { TagPicker } from "@/components/editor/TagPicker";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/InfoTip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { imageMarkdown, useImageUpload } from "@/lib/client/useImageUpload";
import {
  ARTIFACT_MAX_BYTES,
  artifactMarkdown,
  extractHtmlTitle,
  findRelativeAssetRefs,
  isHtmlFile,
  removeArtifactBlocks,
} from "@/lib/markdown/artifactBlock";
import { MarkdownRenderer } from "@/lib/markdown/Renderer";
import { DEFAULT_REPORT_TEMPLATE_MD } from "@/lib/reportTemplate";
import { cn } from "@/lib/utils";
import type { CoAuthor } from "@/lib/types";

// MDEditor is client-only + heavy → dynamic import keeps it out of the server bundle.
const MDEditor = dynamic(() => import("@uiw/react-md-editor"), {
  ssr: false,
  loading: () => (
    <div className="bg-canvas text-subtle flex h-full items-center justify-center text-sm">
      載入編輯器…
    </div>
  ),
});

export interface EditorReport {
  id: string;
  courseId: string;
  courseCode: string;
  courseName: string;
  title: string;
  author: string;
  summary: string;
  coverImageUrl: string | null;
  contentMd: string;
  publishedAt: string | null;
  hasNewChanges: boolean;
  reviewRequested: boolean;
  updatedAtIso: string;
  // v4 extended fields
  subtitle: string;
  tags: string[];
  coAuthors: CoAuthor[];
  authorUid: string | null;
}

type Mode = "write" | "both" | "preview";

const AUTOSAVE_DEBOUNCE_MS = 30_000;
const AUTOSAVE_MAX_WAIT_MS = 120_000;

interface LocalDraft {
  contentMd: string;
  title: string;
  author: string;
  summary: string;
  coverImageUrl: string | null;
  savedAt: number; // epoch ms
}

function lsKey(reportId: string) {
  return `draft:${reportId}`;
}

function readLocalDraft(reportId: string): LocalDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(lsKey(reportId));
    if (!raw) return null;
    return JSON.parse(raw) as LocalDraft;
  } catch {
    return null;
  }
}

function writeLocalDraft(reportId: string, draft: LocalDraft) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(lsKey(reportId), JSON.stringify(draft));
  } catch {
    /* quota / private mode — ignore */
  }
}

/** Sidebar field label with its circled-i usage note. */
function FieldLabel({
  htmlFor,
  children,
  tip,
}: {
  htmlFor?: string;
  children: string;
  tip: React.ReactNode;
}) {
  return (
    <div className="mb-1.5 flex items-center gap-1">
      <Label htmlFor={htmlFor} className="mb-0">
        {children}
      </Label>
      <InfoTip label={children}>{tip}</InfoTip>
    </div>
  );
}

function clearLocalDraft(reportId: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(lsKey(reportId));
  } catch {
    /* ignore */
  }
}

export function ReportEditor({
  initial,
  initialUploads,
  isAdmin = false,
  tagSuggestions = [],
  showTour = false,
}: {
  initial: EditorReport;
  initialUploads: UploadedFile[];
  isAdmin?: boolean;
  /** Keywords used on published reports, for the tag picker. */
  tagSuggestions?: string[];
  /** Open the walkthrough on load (first visit). */
  showTour?: boolean;
}) {
  const router = useRouter();

  // --- state -------------------------------------------------------------
  const [mode, setMode] = React.useState<Mode>("both");
  const [sidebarOpen, setSidebarOpen] = React.useState(true);

  const [draft, setDraft] = React.useState<string>(initial.contentMd);
  const [title, setTitle] = React.useState(initial.title);
  const [author, setAuthor] = React.useState(initial.author);
  const [summary, setSummary] = React.useState(initial.summary);
  const [subtitle, setSubtitle] = React.useState(initial.subtitle);
  const [tags, setTags] = React.useState<string[]>(initial.tags);
  const [coverImageUrl, setCoverImageUrl] = React.useState<string | null>(initial.coverImageUrl);
  const [coAuthors, setCoAuthors] = React.useState<CoAuthor[]>(initial.coAuthors);
  const [authorUid, setAuthorUid] = React.useState<string | null>(initial.authorUid);
  const [optimisticUploadCount, setOptimisticUploadCount] = React.useState(0);
  const [reviewRequested, setReviewRequested] = React.useState(initial.reviewRequested);
  const [reviewTogglePending, setReviewTogglePending] = React.useState(false);
  const [tourOpen, setTourOpen] = React.useState(false);
  const tourSeenRef = React.useRef(!showTour);

  // Author / co-author search state (shared user list)
  const [showAuthorSearch, setShowAuthorSearch] = React.useState(false);
  const [authorQuery, setAuthorQuery] = React.useState("");
  const [showCoAuthorSearch, setShowCoAuthorSearch] = React.useState(false);
  const [coAuthorQuery, setCoAuthorQuery] = React.useState("");
  const [allUsers, setAllUsers] = React.useState<UserSearchResult[] | null>(null);
  const [loadingUsers, setLoadingUsers] = React.useState(false);

  // After a drag/paste upload, ask the server-rendered list to refresh.
  // initialUploads is re-fetched by the parent server component on refresh.
  const refreshUploads = React.useCallback(() => {
    setOptimisticUploadCount(0);
    router.refresh();
  }, [router]);

  // Initial save state reflects what's on the server: it IS saved, just from a
  // previous session. Showing "已儲存 · N 前" immediately on load is friendlier
  // than a blank indicator.
  const [save, setSave] = React.useState<{ state: SaveState; since: Date | null }>({
    state: "saved",
    since: new Date(initial.updatedAtIso),
  });
  // Always start online=true so SSR matches first client render; sync the real
  // navigator.onLine in an effect on mount. Otherwise hydration mismatches
  // because navigator is undefined on the server.
  const [online, setOnline] = React.useState(true);

  // --- offline detection ------------------------------------------------
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOnline(navigator.onLine);
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  // --- first-visit walkthrough -------------------------------------------
  // Opened after mount (the tour measures the DOM) and only once per user;
  // finishing or skipping it records that on the profile.
  const openTour = React.useCallback(() => {
    setMode("both");
    setSidebarOpen(true);
    setTourOpen(true);
  }, []);
  const closeTour = React.useCallback(() => {
    setTourOpen(false);
    if (!tourSeenRef.current) {
      tourSeenRef.current = true;
      void markEditorTourSeenAction();
    }
  }, []);
  React.useEffect(() => {
    // one-shot on mount, like the draft-recovery prompt below
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (showTour) openTour();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- localStorage recovery prompt on mount ----------------------------
  // If the local draft is newer than the server's last-updated timestamp,
  // ask the user whether to restore it. One-shot effect; eslint flags
  // setState-in-effect but this is the legitimate one-time-on-mount case.
  React.useEffect(() => {
    const local = readLocalDraft(initial.id);
    if (!local) return;
    const serverMs = new Date(initial.updatedAtIso).getTime();
    if (local.savedAt <= serverMs) {
      clearLocalDraft(initial.id);
      return;
    }
    const restore = window.confirm(
      "偵測到瀏覽器本地有較新的草稿（可能因為網路斷線未上傳）。要還原嗎？",
    );
    if (restore) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDraft(local.contentMd);
      setTitle(local.title);
      setAuthor(local.author);
      setSummary(local.summary);
    } else {
      clearLocalDraft(initial.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.id]);

  // --- debounced autosave with max-wait ---------------------------------
  // Tracks the most-recent patch + commits when either:
  //   (a) the debounce timer fires (30s of quiet), or
  //   (b) the max-wait window elapses since the first dirty change.
  // Manual Ctrl/Cmd+S triggers an immediate flush.
  const dirtyRef = React.useRef<SaveReportPatch | null>(null);
  const debounceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxWaitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = React.useRef(false);
  const queuedFlushRef = React.useRef(false);
  // Ref-indirection lets `flush` re-invoke itself without TDZ issues.
  const flushRef = React.useRef<() => Promise<void>>(() => Promise.resolve());

  const flush = React.useCallback(async () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (maxWaitTimerRef.current) {
      clearTimeout(maxWaitTimerRef.current);
      maxWaitTimerRef.current = null;
    }
    if (!dirtyRef.current) {
      // Nothing to save — flash "已儲存 · 剛剛" so the user gets visible
      // confirmation that the click registered.
      setSave({ state: "saved", since: new Date() });
      return;
    }
    if (inFlightRef.current) {
      queuedFlushRef.current = true;
      return;
    }
    const patch = dirtyRef.current;
    dirtyRef.current = null;
    inFlightRef.current = true;
    setSave({ state: "saving", since: null });
    const res = await saveReportDraftAction(initial.id, patch);
    inFlightRef.current = false;
    if (res.ok) {
      const now = new Date();
      setSave({ state: "saved", since: now });
      clearLocalDraft(initial.id);
    } else {
      setSave({ state: "error", since: null });
    }
    if (queuedFlushRef.current) {
      queuedFlushRef.current = false;
      // Schedule recursive call via the ref to avoid the TDZ + lint warning.
      void flushRef.current();
    }
  }, [initial.id]);

  React.useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  const queueAutosave = React.useCallback(
    (patch: SaveReportPatch) => {
      // Merge into the pending patch (last-write-wins per field).
      dirtyRef.current = { ...(dirtyRef.current ?? {}), ...patch };

      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => void flush(), AUTOSAVE_DEBOUNCE_MS);
      if (!maxWaitTimerRef.current) {
        maxWaitTimerRef.current = setTimeout(() => void flush(), AUTOSAVE_MAX_WAIT_MS);
      }
    },
    [flush],
  );

  // --- mirror to localStorage only while there's a pending unsaved change.
  // Once flushed (state === "saved"), the in-flight handler clears the
  // backup; we just keep the latest values mirrored *during* the dirty
  // window so an offline / crash mid-edit can recover.
  React.useEffect(() => {
    if (dirtyRef.current === null) return;
    writeLocalDraft(initial.id, {
      contentMd: draft,
      title,
      author,
      summary,
      coverImageUrl: initial.coverImageUrl,
      savedAt: Date.now(),
    });
  }, [draft, title, author, summary, initial.id, initial.coverImageUrl]);

  // --- Ctrl/Cmd+S keyboard shortcut -------------------------------------
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        void flush();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flush]);

  // --- flush on visibility hidden / unload ------------------------------
  React.useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden" && dirtyRef.current) {
        void flush();
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [flush]);

  // --- editor area ref for paste / drag-drop / cursor-insert -----------
  const editorContainerRef = React.useRef<HTMLDivElement>(null);
  const previewPanelRef = React.useRef<HTMLDivElement>(null);

  // Pin body scroll so the editor viewport is always fixed.
  React.useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Drop indicator state. When the user drags an image over the editor pane,
  // we compute the line they're hovering over and show a horizontal accent
  // line at the bottom of that line. The corresponding char offset is stashed
  // in dropOffsetRef so the drop handler inserts at the right place.
  const [dropIndicatorY, setDropIndicatorY] = React.useState<number | null>(null);
  const dropOffsetRef = React.useRef<number | null>(null);

  function getActiveTextarea(): HTMLTextAreaElement | null {
    return editorContainerRef.current?.querySelector("textarea") ?? null;
  }

  // Map mouse Y → line index → char offset, return both the indicator Y to
  // paint and the offset for insertion.
  function computeDropTarget(clientY: number): { offset: number; indicatorY: number } | null {
    const ta = getActiveTextarea();
    if (!ta) return null;
    const rect = ta.getBoundingClientRect();
    const styles = window.getComputedStyle(ta);
    const lineHeight = parseFloat(styles.lineHeight) || 20;
    const paddingTop = parseFloat(styles.paddingTop) || 0;

    const relativeY = clientY - rect.top - paddingTop + ta.scrollTop;
    const lineIndex = Math.max(0, Math.floor(relativeY / lineHeight));
    const lines = draft.split("\n");
    const clampedLine = Math.min(lineIndex, lines.length - 1);

    let offset = 0;
    for (let i = 0; i <= clampedLine; i++) {
      offset += lines[i]?.length ?? 0;
      if (i < clampedLine) offset += 1; // newline between lines
    }
    // Insert at end of the hovered line (between its trailing char and the next \n).
    // For the indicator we want the bottom edge of that line, relative to the
    // editor container (NOT the textarea, since the indicator overlay is
    // mounted on the container).
    const containerRect = editorContainerRef.current?.getBoundingClientRect();
    const indicatorY = containerRect
      ? (clampedLine + 1) * lineHeight + paddingTop - ta.scrollTop + (rect.top - containerRect.top)
      : 0;
    return { offset, indicatorY };
  }

  // Uploads insert their snippet after an await; reading the latest draft
  // through a ref keeps text typed during the upload from being overwritten.
  const draftRef = React.useRef(draft);
  React.useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const insertAt = React.useCallback(
    (snippet: string, offset: number) => {
      const current = draftRef.current;
      const before = current.slice(0, offset);
      const after = current.slice(offset);
      const lead = before.length === 0 || before.endsWith("\n") ? "" : "\n";
      const trail = after.startsWith("\n") || after.length === 0 ? "" : "\n";
      const next = `${before}${lead}${snippet}${trail}${after}`;
      draftRef.current = next;
      setDraft(next);
      queueAutosave({ contentMd: next });
      const ta = getActiveTextarea();
      if (ta) {
        requestAnimationFrame(() => {
          const newPos = before.length + lead.length + snippet.length;
          ta.focus();
          ta.setSelectionRange(newPos, newPos);
        });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const insertAtCursor = React.useCallback(
    (snippet: string) => {
      const ta = getActiveTextarea();
      const offset = ta ? ta.selectionStart : draftRef.current.length;
      insertAt(snippet, offset);
    },
    [insertAt],
  );

  // Uploader specifically for paste/drag-drop. The sidebar has its own.
  const inlineUpload = useImageUpload({ reportId: initial.id });
  // Dedicated uploader for the cover image slot.
  const coverUpload = useImageUpload({ reportId: initial.id });

  // Check, upload and build the ```artifact block for a dropped HTML page
  // (docs/html-artifact-embed.md §2). Returns null when nothing was uploaded.
  const uploadHtmlArtifact = React.useCallback(
    async (f: File): Promise<string | null> => {
      if (f.size > ARTIFACT_MAX_BYTES) {
        toast.error(`「${f.name}」超過 10MB，無法上傳。`);
        return null;
      }
      const html = await f.text();
      const res = await inlineUpload.upload(f);
      if (!res) {
        toast.error(`「${f.name}」上傳失敗，請稍後再試。`);
        return null;
      }
      const refs = findRelativeAssetRefs(html);
      if (refs.length > 0) {
        toast.warning(
          `這個檔案引用了 ${refs.length} 個本機檔案（例如 ${refs[0]}），它們不會跟著上傳，嵌入後會顯示不出來。請把圖片改成網址或直接嵌進 HTML。`,
          { duration: 12000 },
        );
      }
      return artifactMarkdown({
        url: res.downloadUrl,
        title: extractHtmlTitle(html) ?? f.name.replace(/\.html?$/i, ""),
      });
    },
    [inlineUpload],
  );

  const uploadFilesAndInsert = React.useCallback(
    async (fileList: FileList | File[], dropOffset?: number) => {
      const files = Array.from(fileList).filter(
        (f) => f.type.startsWith("image/") || isHtmlFile(f),
      );
      if (files.length === 0) return;
      setOptimisticUploadCount((n) => n + files.length);
      // For drop-with-offset, accumulate inserts at the drop point — each
      // successive image lands right after the previous one.
      let cursorOffset = dropOffset ?? null;
      for (const f of files) {
        let snippet: string | null = null;
        if (isHtmlFile(f)) {
          snippet = await uploadHtmlArtifact(f);
        } else {
          const res = await inlineUpload.upload(f);
          if (res) {
            snippet = imageMarkdown({ filename: res.filename, downloadUrl: res.downloadUrl });
          }
        }
        if (snippet) {
          if (cursorOffset !== null) {
            insertAt(snippet, cursorOffset);
            cursorOffset += snippet.length + 1; // approximate; ok for ordering
          } else {
            insertAtCursor(snippet);
          }
        }
      }
      refreshUploads();
    },
    [inlineUpload, insertAt, insertAtCursor, refreshUploads, uploadHtmlArtifact],
  );

  // Native capture-phase drop handlers — @uiw/react-md-editor's textarea has
  // its own drop behavior that swallows the FIRST drop. Attaching at the
  // container in capture phase guarantees we intercept the event before any
  // descendant handler can act on it.
  React.useEffect(() => {
    const container = editorContainerRef.current;
    if (!container) return;

    const onDragOver = (e: DragEvent) => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      const target = computeDropTarget(e.clientY);
      if (target) {
        setDropIndicatorY(target.indicatorY);
        dropOffsetRef.current = target.offset;
      }
    };
    const onDrop = (e: DragEvent) => {
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const offset = dropOffsetRef.current ?? undefined;
      setDropIndicatorY(null);
      dropOffsetRef.current = null;
      void uploadFilesAndInsert(files, offset);
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.target === container) {
        setDropIndicatorY(null);
        dropOffsetRef.current = null;
      }
    };
    const onDragEnd = () => {
      setDropIndicatorY(null);
      dropOffsetRef.current = null;
    };

    container.addEventListener("dragover", onDragOver, { capture: true });
    container.addEventListener("drop", onDrop, { capture: true });
    container.addEventListener("dragleave", onDragLeave, { capture: true });
    container.addEventListener("dragend", onDragEnd, { capture: true });
    return () => {
      container.removeEventListener("dragover", onDragOver, { capture: true });
      container.removeEventListener("drop", onDrop, { capture: true });
      container.removeEventListener("dragleave", onDragLeave, { capture: true });
      container.removeEventListener("dragend", onDragEnd, { capture: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadFilesAndInsert, draft]);

  // --- field handlers ---------------------------------------------------
  const handleDraftChange = (v: string | undefined) => {
    const value = v ?? "";
    setDraft(value);
    queueAutosave({ contentMd: value });
  };
  // Replace the whole body with the current default template. Goes through the
  // normal autosave path, so ownership checks and hasNewChanges stay server-side.
  const handleResetToTemplate = () => {
    const ok = window.confirm(
      "確定要重設為範本嗎？\n\n目前的內文會全部被範本取代，而且無法復原。標題、摘要、封面與已上傳的檔案不受影響。",
    );
    if (!ok) return;
    setDraft(DEFAULT_REPORT_TEMPLATE_MD);
    queueAutosave({ contentMd: DEFAULT_REPORT_TEMPLATE_MD });
    toast.success("已重設為範本");
  };
  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setTitle(e.target.value);
    queueAutosave({ title: e.target.value });
  };
  const handleSummaryChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setSummary(e.target.value);
    queueAutosave({ summary: e.target.value });
  };
  const handleSubtitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSubtitle(e.target.value);
    queueAutosave({ subtitle: e.target.value });
  };
  const handleTagsChange = (next: string[]) => {
    setTags(next);
    queueAutosave({ tags: next });
  };
  const handleCoverImageUpload = async (file: File) => {
    const res = await coverUpload.upload(file);
    if (res) {
      setCoverImageUrl(res.downloadUrl);
      // Immediately flush so the URL reaches Firestore before any navigation.
      // queueAutosave alone has a 30s debounce that would lose the URL if the
      // user clicks to the preview page right after uploading.
      queueAutosave({ coverImageUrl: res.downloadUrl });
      void flush();
      refreshUploads();
    }
  };

  const handleCoverImageRemove = () => {
    setCoverImageUrl(null);
    queueAutosave({ coverImageUrl: null });
    void flush();
  };

  const openAuthorSearch = async () => {
    setShowAuthorSearch(true);
    if (allUsers === null && !loadingUsers) {
      setLoadingUsers(true);
      const users = await getAllUsersForSearchAction();
      setAllUsers(users);
      setLoadingUsers(false);
    }
  };

  const selectAuthor = (user: UserSearchResult) => {
    setAuthor(user.name);
    setAuthorUid(user.uid);
    queueAutosave({ author: user.name, authorUid: user.uid });
    setAuthorQuery("");
    setShowAuthorSearch(false);
  };

  const clearAuthor = () => {
    setAuthor("");
    setAuthorUid(null);
    queueAutosave({ author: "", authorUid: null });
  };

  const openCoAuthorSearch = async () => {
    setShowCoAuthorSearch(true);
    if (allUsers === null && !loadingUsers) {
      setLoadingUsers(true);
      const users = await getAllUsersForSearchAction();
      setAllUsers(users);
      setLoadingUsers(false);
    }
  };

  const addCoAuthor = (user: UserSearchResult) => {
    if (coAuthors.some((a) => a.uid === user.uid)) return;
    const next = [...coAuthors, { uid: user.uid, name: user.name }];
    setCoAuthors(next);
    queueAutosave({ coAuthors: next });
    setCoAuthorQuery("");
    setShowCoAuthorSearch(false);
  };

  const removeCoAuthor = (uid: string) => {
    const next = coAuthors.filter((a) => a.uid !== uid);
    setCoAuthors(next);
    queueAutosave({ coAuthors: next });
  };

  const filteredAuthorUsers = React.useMemo(() => {
    if (!allUsers) return [];
    const q = authorQuery.toLowerCase();
    return allUsers
      .filter(
        (u) =>
          !coAuthors.some((a) => a.uid === u.uid) &&
          (u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)),
      )
      .slice(0, 8);
  }, [allUsers, authorQuery, coAuthors]);

  const filteredCoAuthorUsers = React.useMemo(() => {
    if (!allUsers) return [];
    const q = coAuthorQuery.toLowerCase();
    return allUsers
      .filter(
        (u) =>
          u.uid !== authorUid &&
          !coAuthors.some((a) => a.uid === u.uid) &&
          (u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)),
      )
      .slice(0, 8);
  }, [allUsers, coAuthorQuery, coAuthors, authorUid]);

  // --- review request toggle --------------------------------------------
  const handleToggleReviewRequested = React.useCallback(async () => {
    const next = !reviewRequested;
    setReviewRequested(next);
    setReviewTogglePending(true);
    const result = await setReviewRequestedAction(initial.id, next);
    if (!result.ok) setReviewRequested(!next); // revert on failure
    setReviewTogglePending(false);
  }, [reviewRequested, initial.id]);

  // --- render -----------------------------------------------------------
  const effectiveSaveState: SaveState = !online ? "offline" : save.state;

  return (
    <div id="main" className="bg-background flex h-screen flex-col overflow-hidden">
      {/* Top bar */}
      <header className="border-border bg-background flex h-14 shrink-0 items-center justify-between gap-4 border-b px-5">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/workspace"
            className="text-muted hover:text-foreground transition-colors"
            aria-label="返回工作區"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <span className="text-2xs text-subtle font-mono whitespace-nowrap uppercase tracking-[0.06em]">
            {initial.courseName}
          </span>
          <span className="text-border-strong">/</span>
          <span className="truncate font-serif text-sm font-semibold">{title || "（無標題）"}</span>
        </div>

        {/* Mode switcher (md+) */}
        <div className="bg-canvas border-border hidden rounded border p-0.5 md:flex">
          {(["write", "both", "preview"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setMode(v)}
              className={cn(
                "text-muted h-7 rounded-sm px-3 text-xs font-medium transition-colors",
                mode === v && "bg-surface text-foreground shadow-sm",
              )}
            >
              {v === "write" ? "Write" : v === "both" ? "Both" : "Preview"}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <SaveStatusIndicator state={effectiveSaveState} since={save.since} />
          <span className="bg-border h-5 w-px" />
          <Button variant="ghost" size="sm" onClick={openTour} data-tour="help">
            <CircleHelp className="mr-1.5 h-4 w-4" /> 教學
          </Button>
          <Button variant="ghost" size="sm" onClick={handleResetToTemplate}>
            <RotateCcw className="mr-1.5 h-4 w-4" /> 重設為範本
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSidebarOpen((o) => !o)}
            aria-pressed={sidebarOpen}
          >
            <PanelRight className="mr-1.5 h-4 w-4" /> 資源
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void flush()}>
            <kbd className="text-2xs text-subtle mr-1 font-mono">⌘S</kbd> 儲存
          </Button>
        </div>
      </header>

      {/* Main */}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 flex-1" data-color-mode="light">
          {(mode === "write" || mode === "both") && (
            <div
              ref={editorContainerRef}
              data-tour="source"
              className={cn(
                "relative min-w-0",
                mode === "both" ? "border-border flex-1 border-r" : "flex-1",
              )}
              onPointerEnter={() => {
                const ta = editorContainerRef.current?.querySelector("textarea");
                ta?.focus({ preventScroll: true });
              }}
              onWheel={(e) => {
                // Forward wheel events to the MDEditor's scrollable content area
                // so hovering over the toolbar still scrolls the editor body.
                const content = editorContainerRef.current?.querySelector(
                  ".w-md-editor-content",
                ) as HTMLElement | null;
                if (content && !content.contains(e.target as Node)) {
                  content.scrollTop += e.deltaY;
                }
              }}
              onPaste={(e) => {
                const imageItems = Array.from(e.clipboardData?.items ?? []).filter((it) =>
                  it.type.startsWith("image/"),
                );
                if (imageItems.length === 0) return;
                e.preventDefault();
                const files = imageItems
                  .map((it) => it.getAsFile())
                  .filter((f): f is File => f !== null);
                void uploadFilesAndInsert(files);
              }}
            >
              <MDEditor
                value={draft}
                onChange={handleDraftChange}
                preview="edit"
                hideToolbar={false}
                visibleDragbar={false}
                height="100%"
                className="!bg-background !rounded-none !border-0"
              />
              {dropIndicatorY !== null && (
                <div
                  aria-hidden="true"
                  className="bg-accent pointer-events-none absolute right-0 left-0 z-50 h-0.5 transition-opacity"
                  style={{ top: dropIndicatorY }}
                />
              )}
            </div>
          )}
          {(mode === "preview" || mode === "both") && (
            <div
              ref={previewPanelRef}
              data-tour="preview"
              tabIndex={-1}
              className="bg-background min-w-0 flex-1 overflow-auto focus:outline-none"
              onPointerEnter={() => previewPanelRef.current?.focus({ preventScroll: true })}
            >
              <div className="mx-auto max-w-[680px] px-10 py-12">
                <MarkdownRenderer content={draft} />
              </div>
            </div>
          )}
        </div>

        {sidebarOpen && (
          <aside className="border-border bg-canvas hidden w-72 shrink-0 overflow-y-auto border-l md:block">
            {/* Review request toggle */}
            <div className="border-border flex items-center gap-2 border-b p-4">
              <button
                type="button"
                onClick={() => void handleToggleReviewRequested()}
                disabled={reviewTogglePending}
                className={cn(
                  "flex w-full items-center gap-3 rounded-md border px-3 py-2.5 text-left transition-colors",
                  reviewRequested
                    ? "border-success/50 bg-success-soft text-success-fg"
                    : "border-border bg-surface text-muted hover:border-accent hover:text-accent",
                  reviewTogglePending && "cursor-wait opacity-60",
                )}
              >
                <span
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px] font-bold",
                    reviewRequested
                      ? "border-success bg-success text-white"
                      : "border-border-strong bg-canvas",
                  )}
                >
                  {reviewRequested && "✓"}
                </span>
                <span className="text-[12.5px] font-medium leading-snug">
                  準備好了，請求教師審核
                </span>
              </button>
              <InfoTip label="請求審核">
                寫完後勾選，教師會收到審核請求並決定是否發布。勾選後仍可繼續修改，也可以取消勾選。
              </InfoTip>
            </div>

            <section className="space-y-4 p-4" data-tour="meta">
              <div>
                <FieldLabel
                  htmlFor="meta-title"
                  tip="文章的主標題，會顯示在首頁卡片與文章頁最上方。"
                >
                  標題
                </FieldLabel>
                <Input id="meta-title" value={title} onChange={handleTitleChange} />
              </div>

              <div>
                <FieldLabel
                  htmlFor="meta-subtitle"
                  tip="選填。顯示在標題下方，補充說明研究主題或對象。"
                >
                  副標題
                </FieldLabel>
                <Input
                  id="meta-subtitle"
                  value={subtitle}
                  onChange={handleSubtitleChange}
                  placeholder="選填"
                />
              </div>

              <div>
                <FieldLabel tip="預設是你自己。作者名稱、系所與學制來自「個人資料」，在那裡修改後，文章頁會一起更新。">
                  作者
                </FieldLabel>
                {authorUid ? (
                  <div className="border-border bg-surface mt-1 flex items-center justify-between rounded border px-2.5 py-1.5 text-[13px]">
                    <span className="font-serif font-medium">{author || "（未署名）"}</span>
                    <button
                      type="button"
                      onClick={clearAuthor}
                      className="text-subtle hover:text-foreground ml-2 shrink-0 font-mono text-[11px]"
                      aria-label="清除作者"
                    >
                      ✕
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void openAuthorSearch()}
                    className="border-border bg-surface mt-1 flex w-full items-center justify-center rounded border border-dashed px-2.5 py-2 font-mono text-[11px] text-subtle transition-colors hover:border-accent hover:text-accent"
                  >
                    ＋ 選擇作者
                  </button>
                )}
                {showAuthorSearch && (
                  <div className="border-border bg-surface mt-1.5 rounded border">
                    <input
                      autoFocus
                      type="text"
                      placeholder="搜尋姓名或 Email…"
                      value={authorQuery}
                      onChange={(e) => setAuthorQuery(e.target.value)}
                      className="w-full rounded-t bg-transparent px-2.5 py-2 font-sans text-[13px] outline-none"
                    />
                    <div className="border-border border-t">
                      {loadingUsers ? (
                        <p className="text-subtle px-2.5 py-2 font-mono text-[11px]">載入中…</p>
                      ) : filteredAuthorUsers.length === 0 ? (
                        <p className="text-subtle px-2.5 py-2 font-mono text-[11px]">
                          {authorQuery ? "無符合結果" : "輸入姓名以搜尋"}
                        </p>
                      ) : (
                        filteredAuthorUsers.map((u) => (
                          <button
                            key={u.uid}
                            type="button"
                            onClick={() => selectAuthor(u)}
                            className="hover:bg-accent/10 flex w-full flex-col px-2.5 py-1.5 text-left"
                          >
                            <span className="font-serif text-[13px] font-medium">{u.name}</span>
                            <span className="text-subtle text-[11px]">{u.email}</span>
                          </button>
                        ))
                      )}
                    </div>
                    <div className="border-border border-t px-2.5 py-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setShowAuthorSearch(false);
                          setAuthorQuery("");
                        }}
                        className="text-subtle font-mono text-[10px] hover:underline"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Co-authors */}
              <div>
                <div className="flex items-center justify-between">
                  <FieldLabel tip="和你一起完成報告的同學。按「＋ 新增」搜尋登入過網站的使用者，他們也會列在文章頁的作者欄。">
                    共同作者
                  </FieldLabel>
                  <button
                    type="button"
                    onClick={() => void openCoAuthorSearch()}
                    className="text-accent border-0 bg-transparent font-mono text-[11px] hover:underline"
                  >
                    ＋ 新增
                  </button>
                </div>

                {coAuthors.length > 0 && (
                  <div className="mt-1.5 flex flex-col gap-1">
                    {coAuthors.map((a) => (
                      <div
                        key={a.uid}
                        className="border-border bg-surface flex items-center justify-between rounded border px-2.5 py-1.5 text-[13px]"
                      >
                        <span className="font-serif font-medium">{a.name}</span>
                        <button
                          type="button"
                          onClick={() => removeCoAuthor(a.uid)}
                          className="text-subtle hover:text-foreground ml-2 shrink-0 font-mono text-[11px]"
                          aria-label={`移除 ${a.name}`}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {showCoAuthorSearch && (
                  <div className="border-border bg-surface mt-1.5 rounded border">
                    <input
                      autoFocus
                      type="text"
                      placeholder="搜尋姓名…"
                      value={coAuthorQuery}
                      onChange={(e) => setCoAuthorQuery(e.target.value)}
                      className="w-full rounded-t bg-transparent px-2.5 py-2 font-sans text-[13px] outline-none"
                    />
                    <div className="border-border border-t">
                      {loadingUsers ? (
                        <p className="text-subtle px-2.5 py-2 font-mono text-[11px]">載入中…</p>
                      ) : filteredCoAuthorUsers.length === 0 ? (
                        <p className="text-subtle px-2.5 py-2 font-mono text-[11px]">
                          {coAuthorQuery ? "無符合結果" : "輸入姓名以搜尋"}
                        </p>
                      ) : (
                        filteredCoAuthorUsers.map((u) => (
                          <button
                            key={u.uid}
                            type="button"
                            onClick={() => addCoAuthor(u)}
                            className="hover:bg-accent/10 flex w-full flex-col px-2.5 py-1.5 text-left"
                          >
                            <span className="font-serif text-[13px] font-medium">{u.name}</span>
                            <span className="text-subtle text-[11px]">{u.email}</span>
                          </button>
                        ))
                      )}
                    </div>
                    <div className="border-border border-t px-2.5 py-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setShowCoAuthorSearch(false);
                          setCoAuthorQuery("");
                        }}
                        className="text-subtle font-mono text-[10px] hover:underline"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <FieldLabel
                  htmlFor="meta-summary"
                  tip="300 字內的研究摘要，顯示在文章頁開頭，首頁卡片會截取前幾行。內文不需要再寫「摘要」一節。"
                >
                  摘要
                </FieldLabel>
                <textarea
                  id="meta-summary"
                  value={summary}
                  onChange={handleSummaryChange}
                  rows={3}
                  className="border-border-strong bg-surface placeholder:text-subtle focus-visible:border-accent focus-visible:ring-accent-soft min-h-[80px] w-full resize-y rounded border px-3 py-2 font-sans text-sm leading-relaxed focus-visible:ring-2 focus-visible:outline-none"
                />
              </div>

              <div>
                <FieldLabel
                  htmlFor="meta-tags"
                  tip="最多 5 個。點欄位可以選網站上已有的關鍵字，或輸入新的後按 Enter。用相同的關鍵字，讀者比較容易找到同主題的文章。"
                >
                  關鍵字
                </FieldLabel>
                <TagPicker
                  id="meta-tags"
                  value={tags}
                  onChange={handleTagsChange}
                  suggestions={tagSuggestions}
                />
              </div>

              <div>
                <FieldLabel tip="顯示在首頁卡片與文章頁頂端，建議用 3:2 橫式圖片。沒有上傳時，會自動產生系徽色塊封面。">
                  封面圖
                </FieldLabel>
                {coverImageUrl ? (
                  <div className="relative overflow-hidden rounded ring-1 ring-border-strong">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={coverImageUrl} alt="" className="aspect-[3/2] w-full object-cover" />
                    <button
                      type="button"
                      onClick={handleCoverImageRemove}
                      className="absolute right-1.5 top-1.5 rounded bg-black/60 px-2 py-0.5 font-mono text-[10px] text-white hover:bg-black/80"
                    >
                      移除
                    </button>
                  </div>
                ) : (
                  <label className="cursor-pointer">
                    <div
                      className={cn(
                        "border-border bg-surface flex aspect-[3/2] w-full flex-col items-center justify-center gap-1.5 rounded border border-dashed text-xs transition-colors hover:border-accent hover:bg-accent/5",
                        coverUpload.state.phase === "uploading" && "opacity-60",
                      )}
                    >
                      {coverUpload.state.phase === "uploading" ? (
                        <span className="text-subtle font-mono">{coverUpload.state.percent}%</span>
                      ) : coverUpload.state.phase === "compressing" ||
                        coverUpload.state.phase === "finalizing" ? (
                        <span className="text-subtle font-mono">處理中…</span>
                      ) : coverUpload.state.phase === "error" ? (
                        <span className="text-warning-fg">上傳失敗，請重試</span>
                      ) : (
                        <>
                          <span className="text-subtle">點擊上傳封面圖</span>
                          <span className="text-subtle/60 font-mono text-[10px]">
                            JPG · PNG · WebP
                          </span>
                        </>
                      )}
                    </div>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="sr-only"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleCoverImageUpload(f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </div>
            </section>

            <div className="border-border border-t" data-tour="files">
              <FilesSidebar
                reportId={initial.id}
                files={initialUploads}
                onRefresh={refreshUploads}
                onInsert={insertAtCursor}
                onAfterDelete={(deletedUrl) => {
                  // Remove `![alt](deletedUrl)` and `![alt](deletedUrl "caption")` lines.
                  const escaped = deletedUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                  const pattern = new RegExp(
                    `^!\\[[^\\]]*\\]\\(${escaped}(?:\\s+"[^"]*")?\\)\\s*$\\n?`,
                    "gm",
                  );
                  const scrubbed = removeArtifactBlocks(draft.replace(pattern, ""), deletedUrl);
                  if (scrubbed !== draft) {
                    setDraft(scrubbed);
                    queueAutosave({ contentMd: scrubbed });
                  }
                }}
              />
              {optimisticUploadCount > 0 && (
                <p className="text-subtle px-4 pb-3 font-mono text-xs">
                  上傳中 · {optimisticUploadCount} 個檔案處理中
                </p>
              )}
            </div>
          </aside>
        )}
      </div>

      {tourOpen && <EditorTour onClose={closeTour} />}
    </div>
  );
}
