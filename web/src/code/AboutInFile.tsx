// SPDX-License-Identifier: MIT
// What is told beside the text of a file: of a declaration what it was built
// for, who uses it and what it uses; of the file the same, and why it could not
// be read.
import type { NameInFile } from "../../../src/shared/code-file";
import { kindFits } from "../../../src/shared/plan-code-kinds";
import type { NodeDetail } from "../../../src/studio/code-graph-detail";
import { basename } from "../app-helpers";
import type { Level } from "../code-graph-draw";
import type { FocusTarget } from "../CodeGraphPanel";
import { GraphReadError } from "../GraphReadError";
import { OpenInEditor } from "../own-editor";
import { PossibleCallers } from "../PossibleCallers";
import { SaidOfFile } from "../questions/SaidInCode";
import { WhyOfSymbol } from "../questions/WhyOfCode";
import { Button } from "../ui/Button";
import type { FoundRow } from "../search/found-rows";
import { usePanelRead } from "../usePanelRead";
import { EntryTies } from "./EntryTies";
import { misfitInWords, whatInWords } from "./file-words";
import { BuiltFor } from "./FolderSide";
import { IndexProblem } from "./IndexProblem";
import { LinkRecord } from "./LinkRecord";
import { MoreActions } from "./MoreActions";
import { UsesShort } from "./UsesShort";

interface Shared {
  round: string;
  codeChanges: number;
  onGo: (level: Level, selected: string | null) => void;
  onOpen: (record: string) => void;
}

export function AboutName({
  id,
  file,
  name,
  holder,
  isRead,
  hasPlan,
  likely,
  onLinked,
  round,
  codeChanges,
  pathStart,
  onSelect,
  onGo,
  onList,
  onPathStart,
  onPath,
  onDraw,
  onOpen,
}: Shared & {
  id: string;
  file: string;
  name: NameInFile | undefined;
  /** The declaration around it. */
  holder: NameInFile | undefined;
  /** The declarations of the file are known. */
  isRead: boolean;
  /** There is a plan it can be linked to. */
  hasPlan: boolean;
  /** Records it may have been built for. */
  likely: readonly (readonly [title: string, rows: readonly FoundRow[]])[];
  /** A link was made, or taken back. */
  onLinked: () => void;
  pathStart: FocusTarget | null;
  onSelect: (id: string) => void;
  onList: (name: FocusTarget, direction: "in" | "out") => void;
  onPathStart: (name: FocusTarget) => void;
  onPath: (to: string) => void;
  onDraw: () => void;
}) {
  const { last, error, retry } = usePanelRead<NodeDetail>(
    `code-graph/detail?id=${encodeURIComponent(id)}`,
    codeChanges,
  );
  if (isRead && !name)
    return (
      <p role="status">This declaration is no longer in the code index.</p>
    );
  if (!name) return null;
  const target = { id, name: last?.name || name.name, file };
  return (
    <>
      <p className="folder-what">
        {whatInWords(name)}
        {holder && (
          <>
            , in{" "}
            <button
              type="button"
              className="text-link"
              onClick={() => onSelect(holder.id)}
            >
              {holder.name}
            </button>
          </>
        )}{" "}
        <OpenInEditor file={file} line={name.named?.line ?? name.line} />
      </p>
      <div className="code-about-name">
        <h2 className="folder-called">{name.name}</h2>
        <MoreActions
          target={target}
          line={name.named?.line ?? name.line}
          start={pathStart}
          onStart={onPathStart}
          onUsers={() => onList(target, "in")}
          onDraw={onDraw}
        />
      </div>
      {last?.note && <p className="code-graph-note">{last.note}</p>}
      <GraphReadError error={error} label="Read it again" retry={retry} />
      {/* What they say is told below, where one asks why. */}
      {hasPlan && (
        <>
          {name.records ? (
            <BuiltFor
              path={file}
              id={id}
              isBrief
              round={round}
              onOpen={onOpen}
            />
          ) : (
            <section aria-label="Built for">
              <h3>Built for</h3>
            </section>
          )}
          {(name.records?.slates ?? [])
            .filter(({ kind }) => !kindFits(kind, name.kind))
            .map(({ id, title, kind }) => (
              <p key={id} className="folder-look">
                {misfitInWords(title, kind, name.kind)}
              </p>
            ))}
          <LinkRecord
            id={id}
            name={name.name}
            linked={(name.records?.slates ?? []).map(({ id }) => id)}
            likely={likely}
            round={round}
            onChanged={onLinked}
          />
        </>
      )}
      {pathStart && pathStart.id !== id && (
        <Button onClick={() => onPath(id)}>
          Call path from {pathStart.name} to here
        </Button>
      )}
      <UsesShort
        id={id}
        file={file}
        direction="in"
        codeChanges={codeChanges}
        onGo={onGo}
        onAll={() => onList(target, "in")}
      />
      {last && (
        <PossibleCallers
          id={id}
          after={last}
          isBelowUses
          onShow={() => onList(target, "in")}
        />
      )}
      <UsesShort
        id={id}
        file={file}
        direction="out"
        codeChanges={codeChanges}
        onGo={onGo}
        onAll={() => onList(target, "out")}
      />
      {last?.exists && <WhyOfSymbol detail={last} id={id} round={round} />}
      {last?.handedOver && (
        <section aria-label="Possible targets">
          <h3>Possible targets</h3>
          <ul role="list" className="uses-short">
            {last.handedOver.map(({ line, name, known }) => (
              <li key={`${line} ${name}`}>
                <code>{name}</code> on line {line}. {known}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function AboutFile({
  path,
  round,
  saidRound,
  codeChanges,
  onGo,
  onProblem,
  onLine,
  onOpen,
}: Shared & {
  path: string;
  saidRound: string;
  onProblem: (path: string) => void;
  /** Goes to a line of the text. */
  onLine: (line: number) => void;
}) {
  const { last, error, retry } = usePanelRead<NodeDetail>(
    `code-graph/detail?path=${encodeURIComponent(path)}&source=1`,
    codeChanges,
  );
  return (
    <>
      <p className="folder-what">
        File in {path.slice(0, path.lastIndexOf("/")) || "the project"}
      </p>
      <h2 className="folder-called">{basename(path)}</h2>
      {last?.note && <p className="code-graph-note">{last.note}</p>}
      {last?.leftOut && <p className="muted">This file has {last.leftOut}.</p>}
      <GraphReadError error={error} label="Read it again" retry={retry} />
      {(last?.status === "failed" || last?.status === "partial") && (
        <IndexProblem detail={last} onOpenProblem={onProblem} />
      )}
      <SaidOfFile file={path} round={saidRound} />
      <BuiltFor path={path} round={round} onOpen={onOpen} />
      <EntryTies
        type="file"
        path={path}
        language={last?.module ?? null}
        onLine={onLine}
        codeChanges={codeChanges}
        onGo={(level) =>
          onGo(level, "anchor" in level ? (level.anchor ?? null) : null)
        }
      />
    </>
  );
}
