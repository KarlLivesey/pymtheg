// SPDX-License-Identifier: MIT
// A folder of the code, to be read: in the middle its files and folders with
// how far what was planned for them is, on the left who uses them, on the
// right what they use, by the folder a person would name.
import type { FolderTies, TiedPlace } from "../../../src/shared/code-ties";
import type { FolderNodes } from "../../../src/studio/code-graph-folders";
import { writeAddress } from "../address";
import { codeAddress } from "../code-graph-history";
import type { FolderView, Level } from "../code-graph-draw";
import type { PlanOverlay } from "../code-graph-plan";
import { follow } from "../Rail";
import { shownState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { usePanelRead } from "../usePanelRead";
import { Beside, Columns, PlannedHere, Row } from "./Columns";
import { Libraries } from "./Libraries";
import { More, said, Tests, type Link } from "./TiedFiles";
import {
  counted,
  goingWith,
  notKnownInWords,
  sentence,
  usesInWords,
} from "./tie-words";

export function FolderColumns({
  folder,
  overlay,
  selected,
  onSelect,
  onGo,
  onOpen,
  onDraw,
  codeChanges,
}: {
  folder: FolderView;
  overlay: PlanOverlay | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Goes to another folder or file. */
  onGo: (level: Level) => void;
  /** Goes into one of this folder. */
  onOpen: (id: string) => void;
  onDraw: () => void;
  codeChanges: number;
}) {
  const read = usePanelRead<FolderTies>(
    `code-graph/folder-ties?dir=${encodeURIComponent(folder.dir)}`,
    codeChanges,
  );
  const ties = read.last;
  const chosen = folder.nodes.some(({ id }) => id === selected)
    ? selected
    : null;
  const { how: goes, elsewhere } = goingWith(folder.edges, chosen);
  const go = (level: Level): ReturnType<Link> => ({
    href: writeAddress(codeAddress({ level, selected: null })),
    onClick: (event) => follow(event, () => onGo(level)),
  });
  const toFile: Link = (path) => go({ type: "file", path });
  const places = (all: readonly TiedPlace[], joins: string) =>
    all.map((place) => (
      <Place
        key={place.path}
        place={place}
        joins={joins}
        chosen={chosen}
        link={go(
          isFile(place)
            ? { type: "file", path: place.path }
            : { type: "folder", dir: place.path },
        )}
      />
    ));
  const users = ties ? usedFrom(ties) : "";
  return (
    <Columns
      title={folder.dir.slice(folder.dir.lastIndexOf("/") + 1) || "Project"}
      said={inIt(folder) + (users && !ties?.early ? `, ${users}` : "")}
      label="In this folder"
      alone="Nothing outside is known to use it, or to be used by it."
      elsewhere={elsewhere}
      read={read}
      isEarly={!!ties?.early}
      selected={selected}
      takesPlace={!!selected?.startsWith("plan:")}
      onSelect={onSelect}
      onDraw={onDraw}
      usedBy={
        ties && {
          folded: sentence(users || "no use known"),
          none: users ? undefined : "Nothing outside is known to use it.",
          list: (
            <>
              {places(ties.usedBy.places, "to")}
              <More
                of={ties.usedBy}
                shown={ties.usedBy.places.length}
                one="place"
              />
              <Tests tests={ties.tests} link={toFile} />
            </>
          ),
        }
      }
      uses={
        ties && {
          folded: usesInWords(ties.uses.total, "place", {
            open: ties.notKnown,
            libraries: ties.libraries,
          }),
          none:
            ties.uses.total + ties.notKnown.links + ties.libraries.links
              ? undefined
              : "It is not known to use anything outside.",
          list: (
            <>
              {places(ties.uses.places, "from")}
              <More
                of={ties.uses}
                shown={ties.uses.places.length}
                one="place"
              />
              {ties.notKnown.links > 0 && (
                <Beside title={notKnownInWords(ties.notKnown)}>
                  <small>most in {ties.notKnown.with.join(", ")}</small>
                </Beside>
              )}
              <Libraries {...ties.libraries} />
            </>
          ),
        }
      }
    >
      <ul role="list">
        {folder.nodes.map(({ id, label, type, files, symbols }) => {
          const plan = overlay?.byNode.get(id);
          return (
            <Row
              key={id}
              id={id}
              selected={selected}
              onSelect={onSelect}
              onEnter={onOpen}
              goes={goes(id)}
              name={type === "dir" ? `${label}/` : label}
              note={
                type === "dir"
                  ? counted(files, "file")
                  : counted(symbols, "declaration")
              }
            >
              {!!plan?.items && <HowFar {...plan} />}
            </Row>
          );
        })}
      </ul>
      <PlannedHere
        overlay={overlay}
        selected={selected}
        onSelect={onSelect}
        onOpen={onOpen}
      />
    </Columns>
  );
}

/** A folder or file outside, what in it has to do with this one, and with
 * what in here. */
function Place({
  place,
  joins,
  chosen,
  link,
}: {
  place: TiedPlace;
  joins: string;
  chosen: string | null;
  link: ReturnType<Link>;
}) {
  const { path, files, total, with: inside, withTotal } = place;
  const goes =
    chosen === null
      ? undefined
      : inside.includes(chosen) ||
        (inside.length < withTotal ? undefined : false);
  const names = files.map((file) => file.slice(file.lastIndexOf("/") + 1));
  return (
    <ul role="list" className="tie-file">
      <li data-goes={said(goes)}>
        <a {...link}>{isFile(place) ? path : `${path}/`}</a>
        {!isFile(place) && (
          <small className="tie-line">{andMore(names, total)}</small>
        )}
        <small className="tie-line">
          {joins} {andMore(inside, withTotal)}
        </small>
      </li>
    </ul>
  );
}
const isFile = ({ path, files }: TiedPlace) => files[0] === path;
const andMore = (names: readonly string[], total: number) =>
  names.join(", ") +
  (total > names.length
    ? ` and ${(total - names.length).toLocaleString("en")} more`
    : "");

/** How much of what was planned for it is built. */
function HowFar({ items, built }: { items: number; built: number }) {
  const state = built === items ? "built" : built ? "unverified" : "planned";
  return (
    <span className="inside-record">
      <StateMark state={shownState(state)}>
        {built.toLocaleString("en")} of {items.toLocaleString("en")} built
      </StateMark>
    </span>
  );
}

function inIt({ nodes, more }: FolderNodes): string {
  if (more)
    return `${(nodes.length + more).toLocaleString("en")} files and folders`;
  const folders = nodes.filter(({ type }) => type === "dir").length,
    files = nodes.length - folders;
  return [
    ...(files || !folders ? [counted(files, "file")] : []),
    ...(folders ? [counted(folders, "folder")] : []),
  ].join(" and ");
}
function usedFrom({ usedBy, tests }: FolderTies): string {
  if (usedBy.total) return `used from ${counted(usedBy.total, "place")}`;
  return tests.total ? `used in ${counted(tests.total, "test file")}` : "";
}
