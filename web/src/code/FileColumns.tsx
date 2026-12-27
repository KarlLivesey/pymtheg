// SPDX-License-Identifier: MIT
// A file of the code, to be read: in the middle what is in it, with the
// records it was built for, on the left who uses it, on the right what it
// uses. What goes with the chosen one stands out, and the rest steps back.
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { FILE_ITSELF, type FileTies } from "../../../src/shared/code-ties";
import type { FileView, SymbolNode } from "../../../src/studio/code-graph";
import type { PlanVersionItem } from "../../../src/architecture/plan-versions-store";
import { writeAddress } from "../address";
import { codeAddress } from "../code-graph-history";
import type { NodePlan } from "../../../src/studio/code-graph-plan";
import { plannedNode, type PlanOverlay } from "../code-graph-plan";
import { GraphReadError } from "../GraphReadError";
import { follow } from "../Rail";
import { Button } from "../ui/Button";
import { shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { useRowKeys } from "../ui/useRowKeys";
import { usePhone } from "../useCompactArchitecture";
import { usePanelRead } from "../usePanelRead";
import { TiesColumn } from "./TiesColumn";
import { byReason, counted, howItUses, whereItIsUsed } from "./tie-words";
import "./file-columns.css";

/** Records named at a declaration; the right side has them all. */
const RECORDS = 2;
/** Names out of libraries. */
const LIBRARY = 5;

export function FileColumns({
  file,
  overlay,
  selected,
  onSelect,
  onShow,
  onFolder,
  onOpen,
  onDraw,
  codeChanges,
}: {
  file: FileView;
  overlay: PlanOverlay | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Goes to another file, to one of its declarations. */
  onShow: (path: string, id?: string) => void;
  onFolder: (dir: string) => void;
  /** Goes into a planned record, to its parts. */
  onOpen: (id: string) => void;
  onDraw: () => void;
  codeChanges: number;
}) {
  const read = usePanelRead<FileTies>(
    `code-graph/file-ties?path=${encodeURIComponent(file.path)}`,
    codeChanges,
  );
  const ties = read.last;
  const list = useRef<HTMLUListElement>(null);
  const keys = useRowKeys(list, {
    open: selected,
    onSelect,
    onLeave: () => {},
    follows: true,
  });
  // One comes to a declaration by the search or a link: it is in sight.
  const isRead = !!ties;
  useEffect(() => {
    list.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest" });
  }, [selected, isRead]);
  // The way back from what was chosen went with it: the focus goes to its row.
  const last = useRef(selected);
  useLayoutEffect(() => {
    const was = last.current;
    last.current = selected;
    if (selected === null && was && document.activeElement === document.body)
      list.current
        ?.querySelector<HTMLElement>(`[data-row="${CSS.escape(was)}"]`)
        ?.focus();
  }, [selected]);
  const names = new Map(file.symbols.map(({ id, name }) => [id, name]));
  const isListed =
    selected === FILE_ITSELF || (selected !== null && names.has(selected));
  const chosen = isListed ? selected : null;
  const link = (path: string, id?: string | null) => ({
    href: writeAddress(
      codeAddress({
        level: { type: "file", path, ...(id ? { anchor: id } : {}) },
        selected: id ?? null,
      }),
    ),
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) =>
      follow(event, () => onShow(path, id ?? undefined)),
  });
  const beside = { chosen, link };
  // On a phone the columns are closed below the file, and say what they hold.
  const phone = usePhone();
  const isFolded = phone && !!ties && !ties.early;
  const state = (
    <>
      <GraphReadError
        error={read.error}
        label="Read again what goes with it"
        retry={read.retry}
      />
      {!ties && !read.error && (
        <p role="status" className="muted">
          Reading what goes with it…
        </p>
      )}
      {ties?.early && (
        <p className="muted">
          The code was not read whole yet, so no link was followed.
        </p>
      )}
    </>
  );
  // An address can outlive its file.
  if (!file.exists) return <NotInIndex path={file.path} onFolder={onFolder} />;
  return (
    <div
      className="file-columns"
      data-chosen={selected === null ? undefined : ""}
    >
      <header>
        <h2>{file.path.slice(file.path.lastIndexOf("/") + 1)}</h2>
        <p>
          {inIt(file)}
          {ties && !ties.early && `, ${usedFrom(ties)}`}
        </p>
        <Button bar onClick={onDraw}>
          Draw it
        </Button>
      </header>
      {(read.error || !ties || ties.early) && (
        <div className="file-columns-state">{state}</div>
      )}
      <TiesColumn
        {...beside}
        label="Uses this"
        folded={isFolded ? sentence(usedFrom(ties)) : null}
        column={ties?.usedBy}
        say={howItUses}
        none={
          ties && !ties.early && !ties.tests.total
            ? "No other file is known to use it."
            : null
        }
      >
        {!!ties?.tests.total && (
          <Beside title={`In ${counted(ties.tests.total, "test file")}`}>
            {ties.tests.files.map((path) => (
              <a key={path} className="tie-path" {...link(path)}>
                {path}
              </a>
            ))}
            {ties.tests.total > ties.tests.files.length && (
              <small>
                and{" "}
                {counted(
                  ties.tests.total - ties.tests.files.length,
                  "more",
                  "more",
                )}
              </small>
            )}
          </Beside>
        )}
      </TiesColumn>
      <section className="file-inside" aria-label="In this file">
        <h3>In this file</h3>
        <ul
          ref={list}
          role="list"
          onKeyDown={keys.onKeyDown}
          onFocus={keys.onFocus}
        >
          {file.page === 1 && (
            <Inside
              id={FILE_ITSELF}
              name="The file itself"
              selected={selected}
              onSelect={onSelect}
              plan={overlay?.byNode.get(FILE_ITSELF)}
            />
          )}
          {file.symbols.map((symbol) => (
            <Inside
              key={symbol.id}
              id={symbol.id}
              name={symbol.name}
              symbol={symbol}
              depth={depthOf(symbol, file.symbols)}
              selected={selected}
              onSelect={onSelect}
              plan={overlay?.byNode.get(symbol.id)}
            />
          ))}
        </ul>
        <Unlisted overlay={overlay} />
        {!!overlay?.planned.length && (
          <>
            <h3>Planned here</h3>
            <ul role="list">
              {overlay.planned.map((item) => {
                const id = plannedNode(item),
                  parts = overlay.parts.get(id);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      aria-current={id === selected || undefined}
                      onClick={() => onSelect(id)}
                    >
                      <Record item={item} />
                    </button>
                    {parts && (
                      <Button look="quiet" bar onClick={() => onOpen(id)}>
                        {counted(parts, "part")}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
      <TiesColumn
        {...beside}
        label="It uses"
        folded={isFolded ? usesInWords(ties) : null}
        column={ties?.uses}
        say={whereItIsUsed}
        none={
          ties && !ties.early && !ties.notKnown.links && !ties.libraries.links
            ? "It is not known to use another file."
            : null
        }
      >
        {!!ties?.notKnown.links && (
          <Beside title={notKnown(ties.notKnown)}>
            {byReason(ties.notKnown.first, file.module).map(
              ({ why, help, at }) => (
                <p key={why}>
                  {why} {help}
                  {at.map(({ id, name, lines }) => (
                    <span
                      key={id}
                      className="tie-open"
                      data-goes={chosen ? String(id === chosen) : undefined}
                    >
                      {name}, {lines.length > 1 ? "lines" : "line"}{" "}
                      {lines.join(", ")}
                    </span>
                  ))}
                </p>
              ),
            )}
            {ties.notKnown.links > ties.notKnown.first.length && (
              <small>
                and{" "}
                {(
                  ties.notKnown.links - ties.notKnown.first.length
                ).toLocaleString("en")}{" "}
                more
              </small>
            )}
          </Beside>
        )}
        {!!ties?.libraries.links && (
          <Beside
            title={
              ties.libraries.calls
                ? `${counted(ties.libraries.calls, "call")} into libraries`
                : `${counted(ties.libraries.links, "link")} into libraries`
            }
          >
            <small>
              {ties.libraries.names.slice(0, LIBRARY).join(", ")}
              {ties.libraries.names.length > LIBRARY && " and more"}
            </small>
          </Beside>
        )}
      </TiesColumn>
    </div>
  );
}

/** What stands in a column without a file of its own. */
function Beside({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="tie-file tie-beside">
      <h4>{title}</h4>
      {children}
    </div>
  );
}

function Inside({
  id,
  name,
  symbol,
  depth = 0,
  selected,
  onSelect,
  plan,
}: {
  id: string;
  name: string;
  symbol?: SymbolNode;
  depth?: number;
  selected: string | null;
  onSelect: (id: string) => void;
  plan?: NodePlan | undefined;
}) {
  return (
    <li style={{ "--depth": depth } as React.CSSProperties}>
      <button
        type="button"
        data-row={id}
        aria-current={id === selected || undefined}
        title={symbol?.note ?? undefined}
        onClick={() => onSelect(id)}
      >
        <span className={symbol ? "inside-name" : "inside-file"}>{name}</span>{" "}
        {symbol && (
          <small>
            {symbol.kind === "function" ? "" : `${symbol.kind}, `}line{" "}
            {symbol.line.toLocaleString("en")}
          </small>
        )}
        <Records plan={plan} />
      </button>
    </li>
  );
}

/** The records one was built for, the first of them by name: the answer has
 * the first few, and how many there are. */
function Records({ plan }: { plan: NodePlan | undefined }) {
  if (!plan) return null;
  const more = Math.max(plan.items, plan.list.length) - RECORDS;
  return (
    <>
      {plan.list.slice(0, RECORDS).map((item) => (
        <Record key={item.item} item={item} />
      ))}
      {more > 0 && <small>and {counted(more, "more record")}</small>}
    </>
  );
}

/** A record with the mark of how far it is; the mark's word is read aloud. */
function Record({ item }: { item: PlanVersionItem }) {
  const state = shownItemState(item.state, item.kind);
  return (
    <span className="inside-record">
      <StateMark state={state}>
        <span className="inside-title">{item.title || item.item}</span>
        <span className="sr-only">, {state.word}</span>
      </StateMark>
    </span>
  );
}

/** Records of declarations that this page does not list, by their names. */
function Unlisted({ overlay }: { overlay: PlanOverlay | null }) {
  if (!overlay?.unlisted.size) return null;
  return (
    <>
      <h3>Elsewhere in this file</h3>
      <ul role="list">
        {[...overlay.unlisted].map(([name, plan]) => (
          <li key={name} className="inside-other">
            <span className="inside-name">{name}</span>
            <Records plan={plan} />
          </li>
        ))}
      </ul>
    </>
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
      <h2>{path.slice(path.lastIndexOf("/") + 1)}</h2>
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

function depthOf(symbol: SymbolNode, all: readonly SymbolNode[]): number {
  let depth = 0;
  for (
    let at: SymbolNode | undefined = symbol;
    at?.parent && depth < 4;
    depth++
  ) {
    const above: string = at.parent;
    at = all.find(({ id }) => id === above);
  }
  return depth;
}

function inIt({ symbols, more }: FileView): string {
  const isFunctions = !more && symbols.every(({ kind }) => kind === "function");
  return counted(
    symbols.length + more,
    isFunctions ? "function" : "declaration",
  );
}
function usedFrom({ usedBy, tests }: FileTies): string {
  const files = usedBy.total + tests.total;
  return files ? `used from ${counted(files, "file")}` : "no use known";
}
const sentence = (words: string) => words[0]!.toUpperCase() + words.slice(1);
function usesInWords({ uses, notKnown: open }: FileTies): string {
  const files = uses.total
    ? `Uses ${counted(uses.total, "file")}`
    : "Uses no other file, as far as is known";
  return open.links ? `${files}, ${notKnown(open)}` : files;
}
function notKnown({ links, calls }: FileTies["notKnown"]): string {
  if (calls === links) return `${counted(calls, "call")} not known`;
  const all = `${counted(links, "link")} not known`;
  return calls ? `${all}, ${calls.toLocaleString("en")} of them calls` : all;
}
