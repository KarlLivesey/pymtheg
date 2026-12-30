// SPDX-License-Identifier: MIT
// A file of the code, to be read: its text, with the plan and its users at the
// lines where something is declared. What one presses on is told of beside it;
// the text stays where it is.
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  FileText,
  NameInFile,
  NamesOfFile,
} from "../../../src/shared/code-file";
import { FILE_ITSELF } from "../../../src/shared/code-ties";
import { basename } from "../app-helpers";
import type { Level } from "../code-graph-draw";
import type { PlanOverlay } from "../code-graph-plan";
import type { FocusTarget } from "../CodeGraphPanel";
import { GraphReadError } from "../GraphReadError";
import { threadOf } from "../questions/SaidRows";
import { linesSaidOf, useSaidIn } from "../questions/SaidInFile";
import { Awaited, FromBefore } from "../ui/Awaited";
import { Button } from "../ui/Button";
import { StateMark } from "../ui/StateMark";
import { useFoldedCode, usePhone } from "../useCompactArchitecture";
import { usePanelRead } from "../usePanelRead";
import { AboutFile, AboutName } from "./AboutInFile";
import type { CodeTextActions } from "./CodeText";
import { FileHead } from "./FileHead";
import { FolderSide } from "./FolderSide";
import {
  likelyRecords,
  marksOf,
  nameAt,
  nextName,
  strongNames,
  type Spot,
} from "./file-names";
import { PlannedHere } from "./PlannedHere";
import "./folder-page.css";
import "./file-page.css";

/** All that is planned here, chosen as a row is. */
const plannedHere = "@planned";
/** A line, where it may not be known yet what is declared: then the press on it
 * is held, with the text it was made on and what was chosen. */
interface AtLine {
  line: number;
  held?: { spot: Spot; hash: string; beside: string | null };
}
type At = AtLine | NameInFile;

const CodeText = lazy(() => import("./CodeText"));

export function FilePage({
  level,
  selected,
  codeChanges,
  round,
  saidRound,
  overlay,
  pathStart,
  planHere,
  about,
  foot,
  codeFailed,
  readAgain,
  onSelect,
  onGo,
  onList,
  onPathStart,
  onPath,
  onProblem,
  onFolder,
  onParts,
  onDraw,
  onLinked,
  onOpenRecord,
}: {
  level: Extract<Level, { type: "file" }>;
  selected: string | null;
  codeChanges: number;
  /** Another number whenever the code or the plan may be another. */
  round: string;
  saidRound: string;
  overlay: PlanOverlay | null;
  pathStart: FocusTarget | null;
  planHere: ReactNode;
  /** What there is to say of a record planned here. */
  about: (item: string) => ReactNode;
  /** How the index is, and to read the code again. */
  foot: ReactNode;
  /** How the code stands could not be read: what says so, and the way to try
   * again. */
  codeFailed: { said: ReactNode; again: () => void } | null;
  /** That alone, for where it stands behind what it is about. */
  readAgain: ReactNode;
  onSelect: (id: string | null) => void;
  onGo: (level: Level, selected: string | null) => void;
  /** To the list of all who use a declaration, or of all it uses. */
  onList: (name: FocusTarget, direction: "in" | "out") => void;
  onPathStart: (name: FocusTarget) => void;
  onPath: (to: string) => void;
  onProblem: (path: string) => void;
  onFolder: (dir: string) => void;
  /** Goes into a planned record, to its parts. */
  onParts: (id: string) => void;
  onDraw: () => void;
  /** A record was linked to something here, or no longer is. */
  onLinked: () => void;
  onOpenRecord: (record: string) => void;
}) {
  const { path, line } = level;
  const read = usePanelRead<FileText>(
    `code-graph/file-text?path=${encodeURIComponent(path)}`,
    codeChanges,
  );
  const file = read.last;
  const namesRead = usePanelRead<NamesOfFile>(
    `code-graph/file-names?path=${encodeURIComponent(path)}`,
    round,
  );
  // Of the text that is shown, or of none: no mark stands at a wrong line.
  const names =
    namesRead.last?.hash === file?.hash ? namesRead.last : undefined;
  const all = useMemo(() => names?.names ?? [], [names]);
  const chosen = all.find(({ id }) => id === selected);
  const text = useRef<CodeTextActions>(null),
    side = useRef<HTMLElement>(null),
    main = useRef<HTMLDivElement>(null);
  /** Where one has come to with nothing chosen: a line, or by the keys what is
   * declared there. */
  const [at, setAt] = useState<At | null>(line ? { line } : null);
  const [came, setCame] = useState(level);
  if (came !== level) {
    setCame(level);
    setAt(line ? { line } : null);
  }
  /** Chosen before the last press, which may have been the first of two. */
  const before = useRef<string | null>(null);
  /** Where one was in the text as the side took its place. */
  const left = useRef<number | null>(null);
  const leaveText = () => {
    if (selected === null)
      left.current = document.scrollingElement?.scrollTop ?? null;
  };
  /** Whatever one does here goes through this: where one has come to is one
   * thing, and with it goes a press that is held. */
  const goTo = (at: At | null, id: string | null = selected) => {
    setAt(at);
    if (id === selected) return;
    leaveText();
    onSelect(id);
  };
  const choose = (id: string | null) => goTo(null, id);
  /** Where one is, without the press. */
  const stay = () => goTo(at && "held" in at ? { line: at.line } : at);
  const press = (spot: Spot, of?: string) => {
    const name = all.find(({ id }) => id === of) ?? nameAt(all, spot);
    if (name) choose(name.id);
  };
  // A press before it is known what is declared there holds until it is, or
  // until something else is chosen, by the press itself as well: from then on
  // that is where one is.
  const held = at && "held" in at ? at.held : undefined;
  if (held && held.beside !== selected) setAt(null);
  const meant =
    held && held.beside === selected && held.hash === names?.hash
      ? nameAt(all, held.spot)?.id
      : undefined;
  const openMeant = useEffectEvent((id: string) => {
    leaveText();
    onSelect(id);
  });
  useEffect(() => {
    if (meant) openMeant(meant);
  }, [meant]);
  const lineOf = chosen?.line ?? null;
  // One comes to the line of what is chosen: from the search, from another
  // file, or back from there.
  const isShown = useRef<Level | null>(null);
  useEffect(() => {
    const to = line ?? lineOf;
    if (to === null || !text.current || isShown.current === level) return;
    isShown.current = level;
    text.current.show(to);
  });
  const isPhone = usePhone(),
    isNarrow = useFoldedCode();
  const { marks, states } = useMemo(() => marksOf(all), [all]);
  const slates = useRef<HTMLDivElement>(null);
  const shown = useMemo(
    () => ({
      marks,
      names: strongNames(all),
      isAbove: isPhone,
      slate: (name: string) =>
        slates.current
          ?.querySelector(`[data-slate="${name}"] svg`)
          ?.cloneNode(true) ?? null,
    }),
    [marks, all, isPhone],
  );
  const likely = useMemo(
    () => likelyRecords(all, overlay?.planned ?? [], chosen?.kind ?? ""),
    [all, overlay, chosen?.kind],
  );
  const saidIn = useSaidIn({ file: path }, saidRound);
  const said = useMemo(
    () =>
      (saidIn?.items ?? []).flatMap((row) =>
        linesSaidOf(row).map((words) => ({
          question: row.question,
          words,
          isYours: !!row.waitsForYou,
        })),
      ),
    [saidIn],
  );
  // Where what is chosen takes the place of the text, the focus goes along,
  // as it does to what one asked for; and back to the text it goes with it.
  const isAsked = selected === FILE_ITSELF || selected === plannedHere,
    isOpen = selected !== null,
    isRead = !!file,
    wasOpen = useRef(isOpen);
  useLayoutEffect(() => {
    const isAlone = !main.current?.offsetParent;
    if (isOpen && (isAlone || isAsked)) side.current?.focus();
    if (!isOpen && wasOpen.current) {
      text.current?.focus();
      if (left.current !== null && document.scrollingElement)
        document.scrollingElement.scrollTop = left.current;
    }
    wasOpen.current = isOpen;
  }, [isRead, isOpen, isAsked, selected]);
  if (file?.text === null)
    return <NotInIndex path={path} onFolder={onFolder} />;
  const again = () => {
    read.retry();
    if (namesRead.error) namesRead.retry();
    codeFailed?.again();
  };
  if (!file || file.text === null)
    return (
      <div className="folder-page file-page">
        <div className="folder-main">
          <Awaited
            what="the file"
            rows={6}
            error={read.error}
            onRetry={again}
          />
          <div className="folder-foot">{foot}</div>
        </div>
      </div>
    );
  // Who comes for a line sees it: no side in its place.
  const go = (level: Level, id: string | null) =>
    onGo(level, isNarrow && "line" in level ? null : id);
  const planned = selected?.startsWith("plan:") ? selected : null;
  const openRecord = (id: string) => onOpenRecord(id.replace(/^plan:/, ""));
  const inSide: { name: string; shows: ReactNode } | null =
    selected === null
      ? null
      : planned
        ? {
            name: "What is planned",
            shows: (
              <>
                {about(planned.slice(5))}
                <Button onClick={() => onParts(planned)}>
                  What is planned in it
                </Button>
              </>
            ),
          }
        : selected === plannedHere
          ? {
              name: "Planned here",
              shows: (
                <div className="file-inside">
                  <PlannedHere
                    overlay={overlay}
                    selected={null}
                    onSelect={choose}
                    onOpen={onParts}
                  />
                </div>
              ),
            }
          : isAsked
            ? {
                name: `About ${basename(path)}`,
                shows: (
                  <AboutFile
                    path={path}
                    round={round}
                    saidRound={saidRound}
                    codeChanges={codeChanges}
                    onGo={go}
                    onProblem={onProblem}
                    onLine={(line) =>
                      go({ type: "file", path, line }, selected)
                    }
                    onOpen={openRecord}
                  />
                ),
              }
            : {
                name: `About ${chosen?.name ?? "it"}`,
                shows: (
                  <AboutName
                    key={selected}
                    id={selected}
                    file={path}
                    name={chosen}
                    holder={all.find(({ id }) => id === chosen?.holder)}
                    isRead={!!names}
                    hasPlan={!!names?.hasPlan}
                    likely={likely}
                    onLinked={onLinked}
                    round={round}
                    codeChanges={codeChanges}
                    pathStart={pathStart}
                    onSelect={choose}
                    onGo={go}
                    onList={onList}
                    onPathStart={onPathStart}
                    onPath={onPath}
                    onDraw={onDraw}
                    onOpen={openRecord}
                  />
                ),
              };
  return (
    <div
      className="folder-page file-page"
      data-beside={inSide ? "" : undefined}
      onFocus={({ target }) => {
        // One has turned to something else.
        if (!target.closest(".code-text")) stay();
      }}
    >
      <div ref={main} className="folder-main">
        {read.error ? (
          <FromBefore what="the file" error={read.error} onRetry={again} />
        ) : (
          codeFailed?.said
        )}
        <FileHead
          file={file}
          names={names}
          overlay={overlay}
          planHere={planHere}
          readAgain={readAgain}
          onItself={() => choose(FILE_ITSELF)}
          onPlanned={choose}
          onAllPlanned={() => choose(plannedHere)}
          onDraw={onDraw}
        />
        <GraphReadError
          error={read.error ? "" : namesRead.error}
          label="Read again what goes with it"
          retry={namesRead.retry}
        />
        <div ref={slates} hidden>
          {[...states].map(([name, state]) => (
            <span key={name} data-slate={name}>
              <StateMark state={state}>{""}</StateMark>
            </span>
          ))}
        </div>
        <Suspense
          fallback={
            <p role="status" className="muted">
              Opening the text…
            </p>
          }
        >
          <CodeText
            key={path}
            path={path}
            name={`Text of ${basename(path)}`}
            text={file.text}
            shown={shown}
            chosen={chosen ? { from: chosen.line, to: chosen.endLine } : null}
            at={at}
            fault={file.fault?.line ?? null}
            said={said}
            start={line ?? lineOf ?? file.fault?.line ?? null}
            actions={text}
            onPress={(spot, of) => {
              before.current = selected;
              if (names) press(spot, of);
              else
                goTo({
                  line: spot.line,
                  held: { spot, hash: file.hash, beside: selected },
                });
            }}
            onTwice={() => choose(before.current)}
            onStep={(by) => {
              const next = nextName(all, chosen ?? at ?? { line: 0 }, by);
              if (!next) return stay();
              if (chosen) choose(next.id);
              else goTo(next);
              text.current?.show(next.line);
            }}
            onEnter={() => {
              if (at) press(at, "id" in at ? at.id : undefined);
            }}
            onLeave={() => {
              if (selected === null) {
                stay();
                return false;
              }
              goTo(chosen ?? null, null);
              return true;
            }}
            onSaid={(here) => {
              const [first, other] = new Set(
                here.map(({ question }) => question),
              );
              if (first && !other) location.hash = threadOf(first);
              else choose(FILE_ITSELF);
            }}
          />
        </Suspense>
        <p className="sr-only" role="status">
          {!chosen && at && "name" in at ? at.name : ""}
        </p>
        {file.now === "same" && <div className="folder-foot">{foot}</div>}
      </div>
      {inSide && (
        <FolderSide
          ref={side}
          name={inSide.name}
          back={basename(path)}
          onClose={() => goTo(chosen ?? null, null)}
        >
          {inSide.shows}
        </FolderSide>
      )}
    </div>
  );
}

/** An address can outlive its file. */
function NotInIndex({
  path,
  onFolder,
}: {
  path: string;
  onFolder: (dir: string) => void;
}) {
  const dir = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  return (
    <div className="file-gone">
      <h2>{basename(path)}</h2>
      <p>
        {path} is not in the index: it was moved or deleted, or it was never
        read.
      </p>
      <Button onClick={() => onFolder(dir)}>
        {dir ? `Go to ${dir}` : "Go to the project"}
      </Button>
    </div>
  );
}
