// SPDX-License-Identifier: MIT
// One document, open: where it lies, what can be done with it, and its text.
import { useMemo, useState, type ReactNode } from "react";
import { CatalogueCompare } from "../CatalogueCompare";
import { DocumentReader } from "../DocumentReader";
import { partsOf } from "../markdown-words";
import { markdownDocument } from "../TextGist";
import { PlannedFrom, usePlanFromDocument } from "../PlanFromDocument";
import { menuReason, useSavingWaits } from "../SaveButton";
import { Button } from "../ui/Button";
import { Menu } from "../ui/Menu";
import type { OpenedDocument } from "../ArchitectureViewData";
import type { Titles } from "./useDocumentTitles";
import "./open-document.css";

export function OpenDocument({
  document: { path, text, fragment, revision, since },
  query,
  paths,
  titles,
  newest,
  kept,
  editWaits,
  past,
  changes,
  onEdit,
  onOpen,
}: {
  document: OpenedDocument;
  query: string;
  paths: ReadonlySet<string>;
  titles: Titles | null;
  /** The revision that is shown. */
  newest: string;
  /** What was written on it and is not saved. */
  kept: ReactNode;
  /** Why it cannot be edited now. */
  editWaits: string | undefined;
  /** An earlier version of the plan is shown: nothing is planned from it. */
  past: boolean;
  /** Counts changes of the plan. */
  changes: number;
  onEdit: () => void;
  onOpen: (path: string, fragment?: string) => void;
}) {
  const reads = markdownDocument(path);
  const [isSource, setSource] = useState(!reads);
  // Where the text begins with its title, that is the title of the page.
  const hasTitle = useMemo(() => /^\s*#/.test(partsOf(text).text), [text]);
  const isNameless = !!titles && !(Object.hasOwn(titles, path) && hasTitle);
  const isOwn = path.startsWith(".pymtheg");
  const planning = usePlanFromDocument(path, revision, changes);
  const waits = useSavingWaits();
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([text], { type: "text/plain;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = path.split("/").at(-1)!;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <div className="document-top">
        <code title={path}>
          <bdi>{path}</bdi>
        </code>
        {!isOwn && (
          <Button bar reason={editWaits ?? waits} onClick={onEdit}>
            Edit
          </Button>
        )}
        <Menu
          label="More"
          ariaLabel="More for this document"
          className="button secondary in-bar"
          items={[
            ...(isOwn
              ? []
              : [
                  {
                    label: "Plan records from it",
                    disabled:
                      !planning.isOpen || planning.state.phase === "busy",
                    reason: waits
                      ? menuReason
                      : past
                        ? "Go back to the current version first"
                        : planning.isOpen === false
                          ? "Start a version first"
                          : undefined,
                    onSelect: planning.plan,
                  },
                ]),
            ...(reads
              ? [
                  {
                    id: "source",
                    label: isSource ? "As it reads" : "Its source",
                    onSelect: () => setSource(!isSource),
                  },
                ]
              : []),
            { label: "Download", onSelect: download },
          ]}
        />
      </div>
      {kept}
      <PlannedFrom state={planning.state} />
      {(isSource || isNameless) && (
        <h2 className="document-name">{path.split("/").at(-1)}</h2>
      )}
      {isOwn && (
        <p>
          Managed by Pymtheg. Inspect or download this metadata; use planning
          and import controls to change the workspace.
        </p>
      )}
      <CatalogueCompare key={"compare" + since} revision={newest} path={path} />
      <DocumentReader
        key={since}
        path={path}
        text={text}
        query={query}
        fragment={fragment ?? ""}
        paths={paths}
        isSource={isSource}
        onSource={() => setSource(true)}
        onOpen={onOpen}
      />
    </>
  );
}
