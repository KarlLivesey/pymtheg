// SPDX-License-Identifier: MIT
// Who uses a declaration, or what it uses: one row for each, with the line
// where. The arrow keys go from row to row, and the code at that line stands
// beside the list, or under the row where there is no room.
import {
  Fragment,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { MayUse } from "../../src/graph/may-use";
import type { Use, Uses, UseSite } from "../../src/graph/uses";
import type { CodeLines } from "../../src/studio/code-graph";
import { MOST_USES_LISTED, USES_LISTED } from "../../src/shared/graph-pages";
import type { Listed } from "./code-graph-history";
import type { FocusTarget } from "./CodeGraphPanel";
import { CodeLine } from "./CodeLine";
import { CopyLocation, NumberedSource } from "./DeclarationSource";
import { GraphReadError } from "./GraphReadError";
import { isPlainKey } from "./search-keys";
import { SameName, Why } from "./may-words";
import { useRowKeys } from "./ui/useRowKeys";
import { usePanelRead } from "./usePanelRead";
import "./code-uses.css";

const roomy = window.matchMedia("(min-width: 1101px)");
const useRoom = () =>
  useSyncExternalStore(
    (notify) => {
      roomy.addEventListener("change", notify);
      return () => roomy.removeEventListener("change", notify);
    },
    () => roomy.matches,
  );
type Doubt = "may" | "not known";
/** A user in its part of the list: one line can stand in two, with a call
 * that is certain and one that is not. */
type Row = Use & { part?: string };
const inPart = (part: string, uses: readonly Use[]): Row[] =>
  uses.map((use) => ({ ...use, part: `${part} ` }));

/** A line of the list by what it is of: it is found again after a read. */
const spot = (use: Row, site: UseSite) =>
  `use:${use.part ?? ""}${use.id ?? use.file}@${site.file}:${site.line}`;
const count = (n: number, one: string, more = one + "s") =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;
/** A call needs no word: nearly all are. */
const how: Record<string, string> = {
  calls: "",
  references: "names it",
  implements: "implements it",
  extends: "extends it",
};

export function CodeUses({
  target,
  direction,
  under,
  onUnder,
  listed,
  onListed,
  selected,
  onSelect,
  onGo,
  onLeave,
  codeChanges,
  notes,
  about,
}: {
  target: FocusTarget;
  direction: "in" | "out";
  /** Only what is in this folder. */
  under: string;
  onUnder: (folder: string) => void;
  /** How much is listed: part of the place, as the line is. */
  listed: Listed;
  onListed: (listed: Listed) => void;
  /** The line whose code is shown (`spot`). */
  selected: string | null;
  onSelect: (spot: string | null) => void;
  /** Goes on to that one's own users, from this line: Back comes to it. */
  onGo: (to: FocusTarget, from: string) => void;
  /** Escape with no line open. */
  onLeave: () => void;
  codeChanges: number;
  /** What the answer cannot know. */
  notes: ReactNode;
  /** Beside the list while no line is open. */
  about: ReactNode;
}) {
  const room = useRoom();
  const list = useRef<HTMLDivElement>(null);
  const { rows = USES_LISTED, tests, named } = listed;
  const question = `code-graph/uses?id=${encodeURIComponent(target.id)}&direction=${direction}&under=${encodeURIComponent(under)}`;
  const read = usePanelRead<Uses>(
    `${question}&limit=${rows}${tests === undefined ? "" : `&tests=${tests}`}`,
    codeChanges,
    "",
    question,
  );
  const found = read.last;
  const certain = found?.uses ?? [];
  const code = certain.filter((use) => !use.test),
    inTests = certain.filter((use) => use.test);
  // Asked for once the certain ones are there: one reader answers both.
  const uncertain = usePanelRead<MayUse | null>(
    found && direction === "in"
      ? `code-graph/may-use?id=${encodeURIComponent(target.id)}&under=${encodeURIComponent(under)}${named ? "&named=1" : ""}`
      : "",
    found ?? "",
    "",
    `${question} may`,
  );
  // Not beside a list that could not be read again: it may be of before.
  const may = read.error || uncertain.error ? null : uncertain.last;
  const reasons = (may?.reasons ?? []).map((reason) => ({
    ...reason,
    uses: inPart(`${reason.match} ${reason.of}`, reason.uses),
  }));
  const sameName = inPart("name", may?.named.uses ?? []);
  const uncertainHere = !!may && (reasons.length > 0 || may.named.calls > 0);
  const uses: Row[] = [
    ...certain,
    ...reasons.flatMap((reason) => reason.uses),
    ...sameName,
  ];
  const hasTests = tests === undefined ? inTests.length > 0 : tests > 0;
  const open = uses
    .flatMap((use) => use.sites.map((site) => ({ use, site })))
    .find(({ use, site }) => spot(use, site) === selected);
  const keys = useRowKeys(list, {
    open: open ? selected : null,
    onSelect,
    onLeave,
    // Without room the code stands under its row.
    follows: room,
  });
  // More were asked for: the first of them takes the focus of the button.
  const next = useRef<{ test: boolean; index: number } | null>(null);
  useLayoutEffect(() => {
    if (!next.current) return;
    const { test, index } = next.current;
    const use = (test ? inTests : code)[index];
    if (!use) return;
    next.current = null;
    // Unless one has gone on to something else meanwhile.
    const at = document.activeElement;
    if (at === document.body || list.current?.contains(at))
      keys.focus(spot(use, use.sites[0]!));
  });
  // The list is where one works: the focus comes to it, or back to the line
  // one left, unless it is somewhere already.
  const arrive = useEffectEvent(() => {
    if (!document.activeElement?.closest(".code-graph-search, dialog"))
      keys.focus(undefined, { preventScroll: !open });
  });
  // The line one left, or the first there is, may be among those that are read
  // second.
  const isRead =
    !!found &&
    ((selected ? !!open : certain.length > 0) ||
      direction === "out" ||
      !!may ||
      !!uncertain.error);
  useLayoutEffect(() => {
    if (isRead) arrive();
  }, [isRead, target.id, direction]);

  /** Further in, as the link beside the code; Back is the browser's. */
  function key(event: KeyboardEvent) {
    const here = (event.target as HTMLElement).dataset.row;
    const use = uses.find((use) =>
      use.sites.some((site) => spot(use, site) === here),
    );
    if (event.key !== "ArrowRight" || !isPlainKey(event) || !use)
      return keys.onKeyDown(event);
    event.preventDefault();
    goTo(use, here!)?.();
  }

  const nameOf = (use: Use) =>
    use.id === null || use.kind === "module" || use.kind === "file"
      ? "The file itself"
      : use.name;
  const goTo = (use: Use, from: string) =>
    use.id === null
      ? null
      : () => onGo({ id: use.id!, name: use.name, file: use.file }, from);
  function line(use: Row, site: UseSite, first: boolean, doubt?: Doubt) {
    const mine = spot(use, site);
    const isOpen = mine === selected;
    return (
      <Fragment key={mine}>
        <button
          type="button"
          className={first ? "use-line" : "use-line again"}
          data-row={mine}
          data-row-of={first ? undefined : spot(use, use.sites[0]!)}
          aria-current={isOpen || undefined}
          onClick={() => onSelect(mine)}
        >
          <CodeLine
            name={first ? nameOf(use) : undefined}
            doubt={doubt}
            how={how[site.kind] ?? site.kind}
            line={site.line}
            text={site.text}
            from={site.from}
            to={site.to}
            times={first ? use.count : 1}
          />
        </button>
        {isOpen && !room && (
          <CodeHere
            use={use}
            site={site}
            name={nameOf(use)}
            direction={direction}
            onGo={goTo(use, mine)}
          />
        )}
      </Fragment>
    );
  }
  /** One row for each user; its other lines once one of them is open. */
  const row = (use: Row, doubt?: Doubt) => {
    const isOpen = open?.use === use;
    const [first, ...others] = use.sites;
    return (
      <li key={use.id ?? use.file}>
        {line(use, first!, true, doubt)}
        {isOpen && others.map((site) => line(use, site, false, doubt))}
        {isOpen && use.lines > use.sites.length && (
          <small className="muted">
            and {count(use.lines - use.sites.length, "more line")}
          </small>
        )}
      </li>
    );
  };
  const byFile = (part: Row[], doubt?: Doubt) => {
    // Under a reason a file is one step further in.
    const Heading = doubt ? "h3" : "h2";
    const files = new Map<string, Row[]>();
    for (const use of part)
      files.set(use.file, [...(files.get(use.file) ?? []), use]);
    return [...files].map(([file, part]) => {
      const cut = file.lastIndexOf("/") + 1;
      return (
        <div key={file} className="use-file">
          <Heading>
            {file.slice(cut)}{" "}
            <small>{file.slice(0, Math.max(0, cut - 1))}</small>
          </Heading>
          <ul role="list">{part.map((use) => row(use, doubt))}</ul>
        </div>
      );
    });
  };
  function showMore(test: boolean, most: number) {
    next.current = { test, index: (test ? inTests : code).length };
    onListed({ ...listed, [test ? "tests" : "rows"]: most });
  }
  return (
    <div className="code-uses">
      <div
        ref={list}
        className="use-list"
        role="region"
        aria-label={
          direction === "in"
            ? `Who uses ${target.name}`
            : `What ${target.name} uses`
        }
        aria-busy={!read.data && !read.error}
        onKeyDown={key}
        onFocus={keys.onFocus}
      >
        <GraphReadError
          error={read.error}
          label="Retry the list"
          retry={read.retry}
        />
        {found ? (
          <p className="use-summary">{summary(found, direction, under)}</p>
        ) : (
          !read.error && <p role="status">Reading who uses it…</p>
        )}
        {found && (under || (found.folders.length > 1 && found.users > 20)) && (
          <p className="use-folders" role="group" aria-label="Only in">
            {under && (
              <button
                type="button"
                className="text-link"
                onClick={() => onUnder("")}
              >
                Everywhere
              </button>
            )}
            {found.folders.map(({ path, users }) => (
              <button
                key={path}
                type="button"
                className="text-link"
                onClick={() => onUnder(path)}
              >
                {path} <small>{users.toLocaleString("en")}</small>
              </button>
            ))}
          </p>
        )}
        {byFile(code)}
        <More
          all={found?.users ?? 0}
          shown={code.length}
          asked={rows}
          onMore={(most) => showMore(false, most)}
        />
        {may && (
          <section className="use-may" aria-label="Calls that may lead here">
            {may.early && (
              <p>
                The first index has not finished, so no call was followed yet.
              </p>
            )}
            {reasons.map((reason) => (
              <Fragment key={reason.match + reason.of}>
                <h2>
                  {reason.calls}
                  {may.atLeast && " or more"} may: <Why {...reason} />.
                </h2>
                {byFile(reason.uses, "may")}
              </Fragment>
            ))}
            {may.named.calls > 0 ? (
              <button
                type="button"
                className="use-line more quiet"
                data-row=""
                aria-expanded={!!named}
                onClick={() => onListed({ ...listed, named: named ? 0 : 1 })}
              >
                {named ? "▾" : "▸"}{" "}
                <SameName
                  may={may}
                  under={under}
                  isMore={uses.length > sameName.length || !!found?.tests}
                />
              </button>
            ) : (
              !may.reasons.length &&
              !may.early && (
                <p className="muted">
                  {!may.atLeast &&
                    `No uncertain call${under && ` in ${under}`} names it.`}
                </p>
              )
            )}
            {byFile(sameName, "not known")}
            {may.atLeast && (
              <p className="muted">
                Only the first {may.looked.toLocaleString("en")} uncertain calls
                were looked at
                {under && !uncertainHere && `: none of them is in ${under}`}.
              </p>
            )}
          </section>
        )}
        <GraphReadError
          error={uncertain.error}
          label="Retry uncertain calls"
          retry={uncertain.retry}
        />
        {!!found?.tests && (
          <button
            type="button"
            className="use-line more"
            data-row=""
            aria-expanded={hasTests}
            onClick={() =>
              onListed({ ...listed, tests: hasTests ? 0 : USES_LISTED })
            }
          >
            {hasTests ? "▾" : "▸"} {count(found.tests, "use")} in tests
          </button>
        )}
        {byFile(inTests)}
        {hasTests && (
          <More
            all={found?.tests ?? 0}
            shown={inTests.length}
            asked={tests ?? rows}
            onMore={(most) => showMore(true, most)}
          />
        )}
        {found && <div className="use-notes">{notes}</div>}
      </div>
      {open && room ? (
        <section aria-label={`Code of ${nameOf(open.use)}`}>
          <CodeHere
            {...open}
            name={nameOf(open.use)}
            direction={direction}
            onGo={goTo(open.use, selected!)}
          />
        </section>
      ) : (
        about
      )}
    </div>
  );
}

/** What is not listed yet, with the way to it as long as there is one. */
function More({
  all,
  shown,
  asked,
  onMore,
}: {
  all: number;
  shown: number;
  asked: number;
  onMore: (most: number) => void;
}) {
  const left = all - shown;
  if (left <= 0) return null;
  const rest = `${left.toLocaleString("en")} ${left === 1 ? "is" : "are"} not listed`;
  return asked >= MOST_USES_LISTED ? (
    <p className="muted">{rest}: choose a folder to see fewer at once.</p>
  ) : (
    <button
      type="button"
      className="use-line more"
      data-row=""
      onClick={() => onMore(Math.min(MOST_USES_LISTED, asked * 4))}
    >
      Show more: {rest} yet
    </button>
  );
}

function summary(found: Uses, direction: "in" | "out", under: string) {
  const { calls, users, files, imports, tests } = found;
  const place = under ? ` in ${under}` : "";
  if (direction === "out")
    return users
      ? `It uses ${count(users, "declaration")} in ${count(files, "file")}${place}.`
      : `It uses nothing that is known for certain${place}.`;
  const others = users && !calls ? count(users, "use") : count(calls, "call");
  return [
    users
      ? `${others} in ${count(files, "file")}${place}.`
      : tests
        ? `Only tests use it${place}.`
        : `Nothing uses it for certain${place}.`,
    ...(imports
      ? [
          `${count(imports, "more file")} ${imports === 1 ? "imports" : "import"} it.`,
        ]
      : []),
  ].join(" ");
}

/** The code at a line, with that line in the middle. */
function CodeHere({
  use,
  site,
  name,
  direction,
  onGo,
}: {
  use: Use;
  site: UseSite;
  name: string;
  /** Of the list, which one goes on in. */
  direction: "in" | "out";
  onGo: (() => void) | null;
}) {
  const { last, error, retry } = usePanelRead<CodeLines | null>(
    `code-graph/lines?path=${encodeURIComponent(site.file)}&line=${site.line}`,
    use,
  );
  const who = name === "The file itself" ? "it" : name;
  const code = useRef<HTMLDivElement>(null);
  const hasRead = !!last;
  useLayoutEffect(() => {
    const box = code.current?.querySelector("pre");
    const line = box?.querySelector<HTMLElement>("strong");
    if (box && line) box.scrollTop = line.offsetTop - box.clientHeight / 2;
    // Under the last row in view it would open out of sight.
    if (hasRead) code.current?.scrollIntoView({ block: "nearest" });
  }, [hasRead, site.line, site.file]);
  return (
    <div className="use-code" ref={code}>
      <p>
        <strong>{name}</strong>
        <code>
          {site.file}:{site.line}
        </code>
        <CopyLocation source={site} />
        {onGo && (
          <button
            type="button"
            className="text-link"
            aria-keyshortcuts="ArrowRight"
            onClick={onGo}
          >
            {direction === "in" ? `Who uses ${who}` : `What ${who} uses`}{" "}
            <kbd className="for-keys">→</kbd>
          </button>
        )}
      </p>
      <GraphReadError error={error} label="Retry the code" retry={retry} />
      {last ? (
        <NumberedSource
          lines={last.lines}
          firstLine={last.firstLine}
          highlight={last.line}
        />
      ) : (
        !error && last === null && <p>Its code is not in the index.</p>
      )}
    </div>
  );
}
