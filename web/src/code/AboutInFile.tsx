// SPDX-License-Identifier: MIT
// What is told beside the text of a file: of a declaration what it was built
// for, who uses it and what it uses; of the file the same, and why it could not
// be read.
import { useRef } from "react";
import type { NameInFile } from "../../../src/shared/code-file";
import type { NodeDetail } from "../../../src/studio/code-graph-detail";
import { basename } from "../app-helpers";
import type { Level } from "../code-graph-draw";
import type { FocusTarget } from "../CodeGraphPanel";
import { GraphReadError } from "../GraphReadError";
import { PossibleCallers } from "../PossibleCallers";
import { SaidOfFile } from "../questions/SaidInCode";
import { WhyOfSymbol } from "../questions/WhyOfCode";
import { Button } from "../ui/Button";
import { usePanelRead } from "../usePanelRead";
import { EntryTies } from "./EntryTies";
import { whatInWords } from "./file-words";
import { BuiltFor } from "./FolderSide";
import { IndexProblem } from "./IndexProblem";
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
  round,
  codeChanges,
  pathStart,
  onSelect,
  onGo,
  onList,
  onPathStart,
  onPath,
  onOpen,
}: Shared & {
  id: string;
  file: string;
  name: NameInFile | undefined;
  /** The declaration around it. */
  holder: NameInFile | undefined;
  /** The declarations of the file are known. */
  isRead: boolean;
  pathStart: FocusTarget | null;
  onSelect: (id: string) => void;
  onList: (name: FocusTarget, direction: "in" | "out") => void;
  onPathStart: (name: FocusTarget) => void;
  onPath: (to: string) => void;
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
        )}
      </p>
      <div className="code-about-name">
        <h2 className="folder-called">{name.name}</h2>
        <MoreActions
          target={target}
          line={name.line}
          start={pathStart}
          onStart={onPathStart}
        />
      </div>
      {last?.note && <p className="code-graph-note">{last.note}</p>}
      <GraphReadError error={error} label="Read it again" retry={retry} />
      {/* What they say is told below, where one asks why. */}
      <BuiltFor path={file} id={id} isBrief round={round} onOpen={onOpen} />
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
  const section = useRef<HTMLElement>(null);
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
        <IndexProblem
          detail={last}
          section={section}
          onOpenProblem={onProblem}
        />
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
