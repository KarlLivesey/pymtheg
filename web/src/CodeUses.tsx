// SPDX-License-Identifier: MIT
// Who uses a declaration, or what it uses: one row for each, with the line
// where. The arrow keys go from row to row, and the code at that line stands
// beside the list, or under the row where there is no room.
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { Use, Uses, UseSite } from "../../src/graph/uses";
import type { CodeLines } from "../../src/studio/code-graph";
import type { FocusTarget } from "./CodeGraphPanel";
import { CodeLine } from "./CodeLine";
import { CopyLocation, NumberedSource } from "./DeclarationSource";
import { GraphReadError } from "./GraphReadError";
import { isPlainKey, pageStep } from "./search-keys";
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
/** Rows read at once, and more each time they are asked for. */
const FIRST = 50;

/** A line of the list by what it is of: it is found again after a read. */
const spot = (use: Use, site: UseSite) =>
  `use:${use.id ?? use.file}@${site.file}:${site.line}`;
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
  selected,
  onSelect,
  onGo,
  onLeave,
  codeChanges,
  uncertain,
  about,
}: {
  target: FocusTarget;
  direction: "in" | "out";
  /** Only what is in this folder. */
  under: string;
  onUnder: (folder: string) => void;
  /** The line whose code is shown (`spot`). */
  selected: string | null;
  onSelect: (spot: string | null) => void;
  /** Goes on to that one's own users. */
  onGo: (to: FocusTarget) => void;
  /** Escape with no line open. */
  onLeave: () => void;
  codeChanges: number;
  /** What is told of calls that are not certain, given what is listed: that
   * is read first. */
  uncertain: (listed: Uses) => ReactNode;
  /** Beside the list while no line is open. */
  about: ReactNode;
}) {
  const room = useRoom();
  const list = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(FIRST);
  const [asked, setAsked] = useState(false);
  const question = `code-graph/uses?id=${encodeURIComponent(target.id)}&direction=${direction}&under=${encodeURIComponent(under)}`;
  const read = usePanelRead<Uses>(
    `${question}&limit=${limit}${asked ? "&tests=1" : ""}`,
    codeChanges,
    "",
    question,
  );
  const found = read.last;
  // Nothing but tests: they are the answer.
  if (found && !found.users && found.tests && !asked) setAsked(true);
  const uses = found?.uses ?? [];
  const open = uses
    .flatMap((use) => use.sites.map((site) => ({ use, site })))
    .find(({ use, site }) => spot(use, site) === selected);
  const [at, setAt] = useState<string | null>(selected);
  const lines = () => [
    ...(list.current?.querySelectorAll<HTMLButtonElement>("[data-line]") ?? []),
  ];
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resting.current), []);
  const go = (index: number) => {
    const line = lines().at(Math.max(0, index));
    if (!line) return;
    line.focus({ preventScroll: true });
    line.scrollIntoView({ block: "nearest" });
    // Once one rests on a line, an open code goes along; where it stands under
    // its row, the rows would move under the keys.
    clearTimeout(resting.current);
    const { spot } = line.dataset;
    if (room && selected && spot)
      resting.current = setTimeout(() => onSelect(spot), 90);
  };
  // More were asked for: the first of them takes the focus of the button.
  const next = useRef<number | null>(null);
  useLayoutEffect(() => {
    const use = next.current === null ? undefined : uses[next.current];
    if (!use) return;
    next.current = null;
    const mine = spot(use, use.sites[0]!);
    lines()
      .find((line) => line.dataset.spot === mine)
      ?.focus();
  });
  // The list is where one works: the focus comes to it, or back to the line
  // one left, unless it is somewhere already.
  const arrive = useEffectEvent(() => {
    if (document.activeElement?.closest(".code-graph-search, dialog")) return;
    const all = lines();
    const left = all.find((line) => line.dataset.spot === selected);
    (left ?? all[0])?.focus({ preventScroll: !left });
  });
  const isRead = !!found;
  useLayoutEffect(() => {
    if (isRead) arrive();
  }, [isRead, target.id, direction]);

  function key(event: KeyboardEvent) {
    if (!isPlainKey(event)) return;
    if (event.key === "Escape") {
      if (selected) onSelect(null);
      else onLeave();
    } else {
      const all = lines();
      const index = all.indexOf(document.activeElement as HTMLButtonElement);
      if (index < 0) return;
      const to: Record<string, number> = {
        ArrowDown: Math.min(all.length - 1, index + 1),
        ArrowUp: index - 1,
        PageDown: Math.min(all.length - 1, index + pageStep),
        PageUp: index - pageStep,
        Home: 0,
        End: all.length - 1,
      };
      if (!(event.key in to)) return;
      go(to[event.key]!);
    }
    event.preventDefault();
    event.stopPropagation();
  }

  const nameOf = (use: Use) =>
    use.id === null || use.kind === "module" || use.kind === "file"
      ? "The file itself"
      : use.name;
  const goTo = (use: Use) =>
    use.id === null
      ? null
      : () => onGo({ id: use.id!, name: use.name, file: use.file });
  function line(use: Use, site: UseSite, first: boolean) {
    const mine = spot(use, site);
    const isOpen = mine === selected;
    return (
      <Fragment key={mine}>
        <button
          type="button"
          className={first ? "use-line" : "use-line again"}
          data-line
          data-spot={mine}
          tabIndex={
            mine === (at ?? spot(uses[0]!, uses[0]!.sites[0]!)) ? 0 : -1
          }
          aria-current={isOpen || undefined}
          onFocus={() => setAt(mine)}
          onClick={() => {
            clearTimeout(resting.current);
            if (!isOpen) onSelect(mine);
            else goTo(use)?.();
          }}
        >
          <CodeLine
            name={first ? nameOf(use) : undefined}
            how={how[site.kind] ?? site.kind}
            line={site.line}
            text={site.text}
            from={site.from}
            mark={direction === "in" ? target.name : use.name}
            times={first ? use.count : 1}
          />
        </button>
        {isOpen && !room && (
          <CodeHere use={use} site={site} name={nameOf(use)} onGo={goTo(use)} />
        )}
      </Fragment>
    );
  }
  /** One row for each user; its other lines once one of them is open. */
  const row = (use: Use) => {
    const isOpen = open?.use === use;
    const [first, ...others] = use.sites;
    return (
      <li key={use.id ?? use.file}>
        {line(use, first!, true)}
        {isOpen && others.map((site) => line(use, site, false))}
        {isOpen && use.count > use.sites.length && (
          <small className="muted">
            and {count(use.count - use.sites.length, "more line")}
          </small>
        )}
      </li>
    );
  };
  const byFile = (part: Use[]) => {
    const files = new Map<string, Use[]>();
    for (const use of part)
      files.set(use.file, [...(files.get(use.file) ?? []), use]);
    return [...files].map(([file, part]) => {
      const cut = file.lastIndexOf("/") + 1;
      return (
        <div key={file} className="use-file">
          <h2>
            {file.slice(cut)} <small>{file.slice(0, cut - 1)}</small>
          </h2>
          <ul role="list">{part.map(row)}</ul>
        </div>
      );
    });
  };
  const shown = uses.filter((use) => !use.test).length;
  const rest = (found?.users ?? 0) - shown;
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
        {byFile(uses.filter((use) => !use.test))}
        {rest > 0 && (
          <button
            type="button"
            className="use-line more"
            data-line
            tabIndex={-1}
            onClick={() => {
              next.current = uses.length;
              setLimit(limit * 4);
            }}
          >
            Show more: {rest.toLocaleString("en")} are not listed yet
          </button>
        )}
        {found && !read.error && direction === "in" && (
          <div className="use-others">{uncertain(found)}</div>
        )}
        {!!found?.tests && (
          <button
            type="button"
            className="use-line more"
            data-line
            tabIndex={-1}
            aria-expanded={asked}
            onClick={() => setAsked(!asked)}
          >
            {asked ? "▾" : "▸"} {count(found.tests, "use")} in tests
          </button>
        )}
        {asked && byFile(uses.filter((use) => use.test))}
      </div>
      {open && room ? (
        <section aria-label={`Code of ${nameOf(open.use)}`}>
          <CodeHere {...open} name={nameOf(open.use)} onGo={goTo(open.use)} />
        </section>
      ) : (
        about
      )}
    </div>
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
  onGo,
}: {
  use: Use;
  site: UseSite;
  name: string;
  onGo: (() => void) | null;
}) {
  const { last, error, retry } = usePanelRead<CodeLines | null>(
    `code-graph/lines?path=${encodeURIComponent(site.file)}&line=${site.line}`,
    use,
  );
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
        <strong>{name}</strong>{" "}
        <code>
          {site.file}:{site.line}
        </code>{" "}
        <CopyLocation source={site} />{" "}
        {onGo && (
          <button type="button" className="text-link" onClick={onGo}>
            Who uses {name === "The file itself" ? "it" : name}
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
