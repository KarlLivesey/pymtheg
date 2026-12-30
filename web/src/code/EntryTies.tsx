// SPDX-License-Identifier: MIT
// Who uses a folder or a file of the code, and what it uses, in two short
// lists: by the place a person would name, or by the names in a file.
import type {
  FileTies,
  FolderTies,
  TiedPlace,
} from "../../../src/shared/code-ties";
import { writeAddress } from "../address";
import { codeAddress } from "../code-graph-history";
import type { Level } from "../code-graph-draw";
import { GraphReadError } from "../GraphReadError";
import { follow } from "../Rail";
import { usePanelRead } from "../usePanelRead";
import { Beside } from "./Beside";
import { Libraries } from "./Libraries";
import { MissingCrate, NotKnown, type OnLine } from "./NotKnown";
import { More, Tests, TiedFiles, type Link } from "./TiedFiles";
import { howItUses, notKnownInWords, whereItIsUsed } from "./tie-words";

export function EntryTies({
  type,
  path,
  onGo,
  onLine,
  language = null,
  codeChanges,
}: {
  type: "dir" | "file";
  path: string;
  /** Goes to another folder or file. */
  onGo: (level: Level) => void;
  /** Goes to a line of the file, whose text is there: each link that is not
   * known is told with its line, then. */
  onLine?: OnLine;
  /** In which it is written, where that is known. */
  language?: string | null;
  codeChanges: number;
}) {
  const read = usePanelRead<FolderTies | FileTies>(
    type === "dir"
      ? `code-graph/folder-ties?dir=${encodeURIComponent(path)}`
      : `code-graph/file-ties?path=${encodeURIComponent(path)}`,
    codeChanges,
  );
  const ties = read.last;
  const go = (level: Level): ReturnType<Link> => ({
    href: writeAddress(codeAddress({ level, selected: null })),
    onClick: (event) => follow(event, () => onGo(level)),
  });
  const toFile: Link = (path, id) =>
    go({ type: "file", path, ...(id ? { anchor: id } : {}) });
  if (!ties)
    return read.error ? (
      <GraphReadError
        error={read.error}
        label="Read again what goes with it"
        retry={read.retry}
      />
    ) : (
      <p role="status" className="muted">
        Reading what goes with it…
      </p>
    );
  // Before the first reading is finished no link is known.
  if (ties.early) return null;
  const { usedBy, uses, tests, notKnown, libraries } = ties;
  const places = (of: FolderTies["uses"]) => (
    <>
      {of.places.map((place) => (
        <Place
          key={place.path}
          place={place}
          link={go(
            isFile(place)
              ? { type: "file", path: place.path }
              : { type: "folder", dir: place.path },
          )}
        />
      ))}
      <More of={of} shown={of.places.length} one="place" />
    </>
  );
  return (
    <div className="entry-ties">
      {usedBy.total + tests.total > 0 && (
        <section aria-label="Used by">
          <h3>Used by</h3>
          {"places" in usedBy ? (
            places(usedBy)
          ) : (
            <TiedFiles column={usedBy} say={howItUses} link={toFile} />
          )}
          <Tests tests={tests} link={toFile} />
        </section>
      )}
      {uses.total + notKnown.links + libraries.links > 0 && (
        <section aria-label="Uses">
          <h3>Uses</h3>
          {"places" in uses ? (
            places(uses)
          ) : (
            <TiedFiles column={uses} say={whereItIsUsed} link={toFile} />
          )}
          {onLine && "hints" in ties ? (
            <NotKnown
              {...ties.notKnown}
              language={language}
              missing={ties.hints.goImport}
              onLine={onLine}
            />
          ) : (
            notKnown.links > 0 && <Beside title={notKnownInWords(notKnown)} />
          )}
          <Libraries {...libraries} />
          {onLine && "hints" in ties && (
            <MissingCrate of={ties.hints.rustDependency} onLine={onLine} />
          )}
        </section>
      )}
    </div>
  );
}

/** A folder or file outside, and what in it has to do with this one. */
function Place({ place, link }: { place: TiedPlace; link: ReturnType<Link> }) {
  const { path, files, total } = place;
  const names = files.map((file) => file.slice(file.lastIndexOf("/") + 1));
  return (
    <p className="entry-place">
      <a {...link}>{isFile(place) ? path : `${path}/`}</a>{" "}
      {!isFile(place) && (
        <small>
          {names.join(", ")}
          {total > names.length &&
            ` and ${(total - names.length).toLocaleString("en")} more`}
        </small>
      )}
    </p>
  );
}
const isFile = ({ path, files }: TiedPlace) => files[0] === path;
