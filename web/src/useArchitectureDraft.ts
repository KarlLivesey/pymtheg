// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { api, readUntilAnswered } from "./api";
import {
  architectureDraftViewSchema,
  type ArchitectureDraft,
} from "../../src/architecture/draft";
import {
  clearDraft,
  createDraftWriter,
  draftBlocked,
  draftPending,
  finishCommittedDraft,
  flushDraft,
  persistDraft,
  type DraftWriter,
} from "../../src/architecture/draft-writer";

/** This tab's recovery-draft key, kept for the tab's life (a reload keeps
 * it; a new tab gets its own), so one tab's unsaved draft never blocks
 * another. Without session storage the tab uses the shared slot. */
const tab = (() => {
  try {
    const known = sessionStorage.getItem("pymtheg.draftTab");
    if (known) return known;
    const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    sessionStorage.setItem("pymtheg.draftTab", key);
    return key;
  } catch {
    return undefined;
  }
})();
const draftPath = "architecture/draft" + (tab ? "?tab=" + tab : "");

export function useArchitectureDraft() {
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [ready, setReady] = useState(false),
    [restored, setRestored] = useState<ArchitectureDraft | null>(null),
    // A draft another tab left (open, or since closed): offered, never
    // blocking this tab.
    [elsewhere, setElsewhere] = useState<{
      tab: string;
      version: number;
      draft: ArchitectureDraft;
    } | null>(null),
    [status, setStatus] = useState("Loading draft recovery…"),
    [error, setError] = useState("");
  const writer = useRef<DraftWriter | null>(null);
  /** Whether the saved draft could not be read, and how often the design was
   * read since this screen opened (`retry`). */
  const unread = useRef(false);
  const designReads = useRef(0);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const before = designReads.current;
    unread.current = false;
    void readUntilAnswered(draftPath, controller.signal)
      .then((raw) => {
        if (!live) return;
        const result = architectureDraftViewSchema.parse(raw);
        writer.current = createDraftWriter(
          result.version,
          result.draft,
          async (version, draft) =>
            architectureDraftViewSchema.parse(
              await api("architecture/draft", { version, draft, tab }),
            ),
          (status, error) => {
            if (live) {
              setStatus(status);
              setError(error);
            }
          },
        );
        setRestored(result.draft);
        setElsewhere(result.elsewhere ?? null);
        setReady(true);
        setError("");
        setStatus("Draft recovery ready");
      })
      .catch((e) => {
        if (!live) return;
        unread.current = true;
        setError(String(e));
        // The design was repaired while this waited for its answer.
        if (designReads.current !== before) setRefreshVersion((n) => n + 1);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [refreshVersion]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (
        writer.current &&
        (draftPending(writer.current) || draftBlocked(writer.current))
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);
  function persist(value: ArchitectureDraft | null) {
    // Nothing to keep, and nothing kept: nothing to write.
    if (writer.current && (value || writer.current.value))
      persistDraft(writer.current, value);
  }
  /** Keeps again what was thrown away, as it was. */
  async function bringBack(value: ArchitectureDraft) {
    if (!writer.current || writer.current.value)
      throw Error("Something else is being written now.");
    persistDraft(writer.current, value);
    setRestored(value);
    await flushDraft(writer.current);
    if (writer.current.failure) throw writer.current.failure;
  }
  /** Offers it no more: it, and nothing that was kept since. */
  const letGo = (cleared: ArchitectureDraft | null) =>
    setRestored((now) => (now === cleared ? null : now));
  async function clear() {
    if (!writer.current) throw Error("Draft recovery is not ready");
    const cleared = writer.current.value;
    await clearDraft(writer.current);
    letGo(cleared);
  }
  async function afterCommit() {
    if (!writer.current)
      return "The design was saved. Recovery is not ready; reload to review saved drafts.";
    const cleared = writer.current.value;
    const warning = await finishCommittedDraft(writer.current, () => {
      setReady(false);
      setRestored(null);
      setRefreshVersion((n) => n + 1);
    });
    if (!warning) letGo(cleared);
    return warning;
  }
  /** Moves the draft another tab left into this tab, offered as this tab's
   * own recovered draft (restore or discard it). */
  async function takeOver() {
    if (!writer.current || !elsewhere || !tab) return;
    const taken = architectureDraftViewSchema.parse(
      await api("architecture/draft", {
        version: writer.current.version,
        tab,
        adopt: { tab: elsewhere.tab, version: elsewhere.version },
      }),
    );
    writer.current.version = taken.version;
    writer.current.value = taken.draft;
    setElsewhere(null);
    setRestored(taken.draft);
  }
  function download() {
    const url = URL.createObjectURL(
        new Blob([JSON.stringify(writer.current?.value ?? restored, null, 2)], {
          type: "application/json",
        }),
      ),
      link = document.createElement("a");
    link.href = url;
    link.download = "architecture-draft.json";
    link.click();
    URL.revokeObjectURL(url);
  }
  return {
    refresh: () => {
      if (
        (writer.current &&
          (draftPending(writer.current) || draftBlocked(writer.current))) ||
        writer.current?.value
      )
        throw Error(
          "Keep or discard the current recovery draft before loading another.",
        );
      setReady(false);
      setRefreshVersion((n) => n + 1);
    },
    /** The design was read: a saved draft that could not be is read again. */
    retry: () => {
      designReads.current++;
      if (unread.current) setRefreshVersion((n) => n + 1);
    },
    ready,
    restored,
    elsewhere: tab ? elsewhere : null,
    takeOver,
    status,
    error,
    persist,
    clear,
    bringBack,
    afterCommit,
    download,
    dismiss: () => setRestored(null),
    keep: () => {
      setRestored(writer.current?.value ?? null);
    },
  };
}
