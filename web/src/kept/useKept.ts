// SPDX-License-Identifier: MIT
// What someone wrote and has not saved, once its editor is closed: what it is
// called, and the ways on from there. One choice takes the others away at once.
import { useEffect, useRef } from "react";
import type { ArchitectureDraft } from "../../../src/architecture/draft";
import type {
  ArchitectureIndex,
  PlanItem,
} from "../../../src/architecture/schema";
import { status, type PlanTarget } from "../ArchitectureViewData";
import type { WrittenDocument } from "../documents/DocumentEditor";
import { listed } from "../documents/documents-of";
import { noTitles, type Titles } from "../documents/useDocumentTitles";
import { useRead } from "../home/useRead";
import { draftPlace, keepDraftPlace, type NewPlace } from "../plan/draft-place";
import { tellDone } from "../ui/undo";
import type { useArchitectureDraft } from "../useArchitectureDraft";

/** What it is, within a sentence. */
export function keptName(kept: ArchitectureDraft, titles: Titles | null) {
  if (kept.kind === "document") {
    const { path } = kept.document;
    return kept.createOnly
      ? `your new document “${path}”`
      : `what you wrote on “${listed(path, titles ?? noTitles).title}”`;
  }
  const { title, kind } = kept.item;
  const name = title.trim();
  return kept.target
    ? `what you wrote on “${name || kept.target.originalId}”`
    : `your new ${status(kind)}${name ? ` “${name}”` : ""}`;
}

/** The path, or the next free one beside it. */
function freePath(path: string, taken: ReadonlySet<string>) {
  const dot = path.lastIndexOf(".");
  const [name, end] =
    dot < 0 ? [path, ".md"] : [path.slice(0, dot), path.slice(dot)];
  let free = path;
  for (let n = 1; taken.has(free); n++)
    free = `${name}-recovered${n > 1 ? `-${n}` : ""}${end}`;
  return free;
}

export function useKept({
  draft,
  titles,
  index,
  activeRevision,
  readCurrent,
  isWriting,
  write,
  openPlanEditor,
  failed,
}: {
  draft: ReturnType<typeof useArchitectureDraft>;
  titles: Titles | null;
  index: ArchitectureIndex | null;
  activeRevision: string;
  /** Shows the current version of the plan, where another is shown. */
  readCurrent: () => Promise<ArchitectureIndex | null>;
  /** An editor is open: nothing is brought back over what is in it. */
  isWriting: boolean;
  write: (document: WrittenDocument) => void;
  openPlanEditor: (
    base: string,
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
    recovered: boolean,
    place: NewPlace | undefined,
  ) => void;
  failed: (error: unknown) => void;
}) {
  const kept = draft.restored;
  const written = kept?.kind === "document" ? kept : undefined;
  const path = written?.document.path;
  // What stood there when it was begun: only that tells what was changed.
  const from = useRead<{ text: string }>(
    written && !written.createOnly && written.baseRevision
      ? `architecture/document?${new URLSearchParams({
          revision: written.baseRevision,
          path: written.document.path,
        })}`
      : null,
    0,
  ).value?.text;
  const writing = useRef(isWriting);
  useEffect(() => {
    writing.current = isWriting;
  }, [isWriting]);

  /** Opens a document's words in the editor. */
  async function goOnWith(asNew: boolean) {
    if (!written || !path) return;
    draft.dismiss();
    try {
      const { text } = written.document;
      const current =
        index?.id === activeRevision ? index : await readCurrent();
      const paths = new Set(current?.documents.map((one) => one.path));
      // Where it was removed since, saving puts it there again.
      const isNew = asNew || !!written.createOnly || !paths.has(path);
      write({
        path: asNew ? freePath(path, paths) : path,
        text,
        isNew,
        from: isNew
          ? { revision: current?.id ?? "" }
          : {
              revision: written.baseRevision,
              ...(from !== undefined && { path, text: from }),
            },
      });
    } catch (error) {
      draft.keep();
      failed(error);
    }
  }
  return {
    kept,
    /** The document it is of. */
    path,
    isNew: !!written?.createOnly,
    from,
    name: kept && keptName(kept, titles),
    goOn: () => {
      if (kept?.kind !== "plan") return void goOnWith(false);
      draft.dismiss();
      openPlanEditor(
        kept.baseRevision,
        kept.item,
        kept.target,
        true,
        kept.target ? undefined : draftPlace(),
      );
    },
    asNew: () => void goOnWith(true),
    discard: () => {
      if (!kept) return;
      const place = draftPlace();
      draft.dismiss();
      draft
        .clear()
        .then(() => {
          keepDraftPlace();
          tellDone({
            text: `Thrown away: ${keptName(kept, titles)}`,
            here: () => true,
            undo: async () => {
              if (writing.current)
                throw Error("Something else is being written now.");
              await draft.bringBack(kept);
              keepDraftPlace(place);
            },
          });
        })
        .catch((error: unknown) => {
          draft.keep();
          failed(error);
        });
    },
  };
}
