// SPDX-License-Identifier: MIT
// A file of the code, to be read: in the middle what is in it, with the
// records it was built for, on the left who uses it, on the right what it
// uses. What goes with the chosen one stands out, and the rest steps back.
import { FILE_ITSELF, type FileTies } from "../../../src/shared/code-ties";
import type { FileView, SymbolNode } from "../../../src/studio/code-graph";
import { writeAddress } from "../address";
import { codeAddress } from "../code-graph-history";
import type { NodePlan } from "../../../src/studio/code-graph-plan";
import type { PlanOverlay } from "../code-graph-plan";
import { Button } from "../ui/Button";
import { follow } from "../Rail";
import { usePanelRead } from "../usePanelRead";
import { Beside, Columns, PlannedHere, RecordName, Row } from "./Columns";
import { Libraries } from "./Libraries";
import { Tests, TiedFiles, type Link } from "./TiedFiles";
import {
  byReason,
  counted,
  goingWith,
  howItUses,
  notKnownInWords,
  sentence,
  usesInWords,
  whereItIsUsed,
} from "./tie-words";

/** Records named at a declaration; the right side has them all. */
const RECORDS = 2;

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
  const names = new Map(file.symbols.map(({ id, name }) => [id, name]));
  const isListed =
    selected === FILE_ITSELF || (selected !== null && names.has(selected));
  const chosen = isListed ? selected : null;
  const link: Link = (path, id) => ({
    href: writeAddress(
      codeAddress({
        level: { type: "file", path, ...(id ? { anchor: id } : {}) },
        selected: id ?? null,
      }),
    ),
    onClick: (event) => follow(event, () => onShow(path, id ?? undefined)),
  });
  const { how: goes, elsewhere } = goingWith(file.edges, chosen);
  const records = (id: string) => <Records plan={overlay?.byNode.get(id)} />;
  // An address can outlive its file.
  if (!file.exists) return <NotInIndex path={file.path} onFolder={onFolder} />;
  return (
    <Columns
      title={file.path.slice(file.path.lastIndexOf("/") + 1)}
      said={inIt(file) + (ties && !ties.early ? `, ${usedFrom(ties)}` : "")}
      label="In this file"
      elsewhere={elsewhere}
      read={read}
      isEarly={!!ties?.early}
      selected={selected}
      takesPlace={selected !== null}
      onSelect={onSelect}
      onDraw={onDraw}
      usedBy={
        ties && {
          folded: sentence(usedFrom(ties)),
          none:
            ties.usedBy.total + ties.tests.total
              ? undefined
              : "No other file is known to use it.",
          list: (
            <>
              <TiedFiles
                column={ties.usedBy}
                say={howItUses}
                chosen={chosen}
                link={link}
              />
              <Tests tests={ties.tests} link={link} />
            </>
          ),
        }
      }
      uses={
        ties && {
          folded: usesInWords(ties.uses.total, "file", {
            open: ties.notKnown,
            libraries: ties.libraries,
          }),
          none:
            ties.uses.total + ties.notKnown.links + ties.libraries.links
              ? undefined
              : "It is not known to use another file.",
          list: (
            <>
              <TiedFiles
                column={ties.uses}
                say={whereItIsUsed}
                chosen={chosen}
                link={link}
              />
              <NotKnown
                {...ties.notKnown}
                language={file.module}
                chosen={chosen}
              />
              <Libraries {...ties.libraries} />
            </>
          ),
        }
      }
    >
      <ul role="list">
        {file.page === 1 && (
          <Row
            id={FILE_ITSELF}
            selected={selected}
            onSelect={onSelect}
            goes={goes(FILE_ITSELF)}
            name="The file itself"
            isFile
          >
            {records(FILE_ITSELF)}
          </Row>
        )}
        {file.symbols.map((symbol) => (
          <Row
            key={symbol.id}
            id={symbol.id}
            selected={selected}
            onSelect={onSelect}
            depth={depthOf(symbol, file.symbols)}
            title={symbol.note ?? undefined}
            name={symbol.name}
            note={`${symbol.kind === "function" ? "" : `${symbol.kind}, `}line ${symbol.line.toLocaleString("en")}`}
            goes={goes(symbol.id)}
          >
            {records(symbol.id)}
          </Row>
        ))}
      </ul>
      <Unlisted overlay={overlay} />
      <PlannedHere
        overlay={overlay}
        selected={selected}
        onSelect={onSelect}
        onOpen={onOpen}
      />
    </Columns>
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
        <RecordName key={item.item} item={item} />
      ))}
      {more > 0 && <small>and {counted(more, "more record")}</small>}
    </>
  );
}

/** Links that lead nowhere known: on which line, and why. */
function NotKnown({
  language,
  chosen,
  ...open
}: FileTies["notKnown"] & {
  language: string | null;
  chosen: string | null;
}) {
  if (!open.links) return null;
  const more = open.links - open.first.length;
  return (
    <Beside title={notKnownInWords(open)}>
      {byReason(open.first, language).map(({ why, help, at }) => (
        <p key={why}>
          {why} {help}
          {at.map(({ id, name, lines }) => (
            <span
              key={id}
              className="tie-open"
              data-goes={chosen ? String(id === chosen) : undefined}
            >
              {name}, {lines.length > 1 ? "lines" : "line"} {lines.join(", ")}
            </span>
          ))}
        </p>
      ))}
      {more > 0 && <small>and {more.toLocaleString("en")} more</small>}
    </Beside>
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
