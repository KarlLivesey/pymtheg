// SPDX-License-Identifier: MIT
// The explorer sidebar: the view's title, searchable design files with
// unsaved markers, the new-design button and the workspace guide link.
import { isPlainKey } from "./search-keys";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { aboutDesign } from "../../src/language/about";
import type { ProjectView, StudioFile } from "../../src/studio/protocol";
import { basename } from "./app-helpers";
import { designWords } from "./design-words";
import "./fault-marks.css";
import { narrowingSearch } from "./narrowing-search";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";

/** What each says of itself, read once for each text of it. */
const abouts = new WeakMap<StudioFile, string>();
function aboutOf(file: StudioFile): string {
  let about = abouts.get(file);
  if (about === undefined)
    abouts.set(file, (about = aboutDesign(file.text) ?? ""));
  return about;
}

/** So many of those that need a look stand before all others. */
const mostFirst = 8;

const fileOrder = new Intl.Collator("en", { numeric: true });

function comparePaths(a: string, b: string) {
  return fileOrder.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

// Filtering preserves path order. Locate a path without scanning
// every match or building another index for the explorer.
function filePosition(files: readonly { path: string }[], path: string) {
  let start = 0;
  let end = files.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const order = comparePaths(files[middle]!.path, path);
    if (order === 0) return middle;
    if (order < 0) start = middle + 1;
    else end = middle;
  }
  return -1;
}

export function FileExplorer({
  project,
  file,
  draftPaths,
  focus,
  modalOpen,
  architectureOpen,
  onNewDesign,
  onOpen,
  onClose,
}: {
  project: ProjectView | null;
  file: string;
  draftPaths: ReadonlySet<string>;
  /** The open file, whose line gets the focus; another `count` each time. */
  focus?: { file: string; count: number } | undefined;
  modalOpen: boolean;
  architectureOpen: boolean;
  onNewDesign: () => void;
  onOpen: (path: string) => void;
  /** It is a screen of its own, to be closed again. */
  onClose: (() => void) | undefined;
}) {
  const [fileQuery, setFileQuery] = useState(""),
    [filterPaths, setFilterPaths] = useState<ReadonlySet<string> | null>(null),
    [fileLimit, setFileLimit] = useState(200);
  const list = useRef<HTMLDivElement>(null);
  const isScreen = !!onClose;
  // The open design, not the search: that would bring up the keyboard.
  useEffect(() => {
    if (!isScreen) return;
    const row =
      list.current?.querySelector<HTMLElement>('[aria-current="true"]') ??
      list.current?.querySelector<HTMLElement>(".file-row, .file-search");
    row?.focus();
  }, [isScreen]);
  const focused = useRef(0);
  useEffect(() => {
    if (!focus || focus.count === focused.current || focus.file !== file)
      return;
    const row = list.current?.querySelector<HTMLElement>(
      '.file-row[aria-current="true"]',
    );
    if (!row) return;
    focused.current = focus.count;
    row.scrollIntoView({ block: "nearest" });
    row.focus({ preventScroll: true });
  });
  const sources = project?.files;
  const ordered = useMemo(
    () => [...(sources ?? [])].sort((a, b) => comparePaths(a.path, b.path)),
    [sources],
  );
  const query = fileQuery.toLowerCase();
  const searchPaths = useMemo(
    () =>
      narrowingSearch(ordered, (files, needle) => ({
        rows: needle
          ? files.filter(
              (f) =>
                f.path.toLowerCase().includes(needle) ||
                aboutOf(f).toLowerCase().includes(needle),
            )
          : files,
      })),
    [ordered],
  );
  // To look for one is offered where they do not all fit.
  const [isLong, setIsLong] = useState(false);
  useLayoutEffect(() => {
    const rows = list.current,
      box = rows?.closest(".sidebar");
    if (!rows || !box) return;
    const measure = () => {
      const search = rows.querySelector<HTMLElement>(".file-search");
      setIsLong(
        box.scrollHeight - (search?.offsetHeight ?? 0) > box.clientHeight + 1,
      );
    };
    const room = new ResizeObserver(measure);
    room.observe(box);
    room.observe(rows);
    measure();
    return () => room.disconnect();
  }, [sources]);
  const canSearch = isLong || !!fileQuery;
  // Nobody is led to a list with nothing in it.
  const isThere = !!sources?.length || draftPaths.size > 0;
  const pathMatches = searchPaths(query).rows;
  // While typing, keep the filter stable until the set of draft paths changes.
  const unsavedOnly = filterPaths !== null;
  if (filterPaths && !samePaths(filterPaths, draftPaths))
    setFilterPaths(draftPaths);
  const matches = useMemo(
    () =>
      filterPaths
        ? pathMatches.filter((f) => filterPaths.has(f.path))
        : pathMatches,
    [pathMatches, filterPaths],
  );
  const known = project?.known;
  const wordOf = useMemo(() => designWords(known), [known]);
  // On a screen of its own one looks for what to do next: faults come first.
  // As it stands when it opens: no row moves under the finger, or takes the
  // focus with it, because a check ends.
  const [firstPaths] = useState(() => {
    const having = (sign: string) =>
      ordered.filter(({ path }) => wordOf(path).sign === sign);
    return isScreen
      ? [...having("fault"), ...having("look")]
          .slice(0, mostFirst)
          .map(({ path }) => path)
      : [];
  });
  const needed = useMemo(
    () =>
      query || unsavedOnly
        ? []
        : firstPaths.flatMap(
            (path) => matches.find((one) => one.path === path) ?? [],
          ),
    [firstPaths, query, unsavedOnly, matches],
  );
  const folders = useMemo(
    () =>
      byFolder(matches.slice(0, fileLimit).filter((f) => !needed.includes(f))),
    [matches, fileLimit, needed],
  );
  // Keep a matching current file reachable without expanding all prior pages.
  const currentIndex = useMemo(
    () => filePosition(matches, file),
    [matches, file],
  );
  const pinned =
    currentIndex >= fileLimit && !needed.some(({ path }) => path === file);
  const nextFile =
    matches[currentIndex === fileLimit ? fileLimit + 1 : fileLimit];
  const enterPath = useMemo(() => {
    if (!fileQuery) return;
    if (matches.length === 1) return matches[0]!.path;
    // With several matches, require the full path with its original case.
    if (filePosition(matches, fileQuery) >= 0) return fileQuery;
  }, [matches, fileQuery]);
  // The pager disappears on the last page. Follow the first new path even
  // when folder grouping inserts it above previously visible files.
  const pageFocus = useRef<string | undefined>(undefined);
  const focusNewRow = useCallback((row: HTMLButtonElement | null) => {
    if (row && row.ariaLabel === pageFocus.current) {
      pageFocus.current = undefined;
      row.focus();
    }
  }, []);
  // The text of some comes only as they are opened: their rows would grow then.
  const [late, setLate] = useState<ReadonlySet<string>>();
  if (!late && sources)
    setLate(
      new Set(
        sources.filter((f) => f.loaded === false).map(({ path }) => path),
      ),
    );
  const aboutOfPath = (path: string) => {
    if (late?.has(path)) return "";
    const at = filePosition(ordered, path);
    return at < 0 ? "" : aboutOf(ordered[at]!);
  };
  function fileButton(path: string, label = basename(path), isSaid = false) {
    const { words, sign } = wordOf(path),
      about = aboutOfPath(path);
    return (
      <button
        ref={focusNewRow}
        className={`file-row ${file === path ? "selected" : ""}`}
        onClick={() => onOpen(path)}
        aria-current={file === path ? "true" : undefined}
        title={[path, about, words].filter(Boolean).join("\n")}
        aria-label={path}
        aria-description={[about, words].filter(Boolean).join(" ")}
      >
        <strong>{label}</strong>
        {isSaid && <span className="file-words">{words}</span>}
        {sign && <i className={`fault-sign ${sign}`} aria-hidden="true" />}
        {draftPaths.has(path) && (
          <i className="dirty-dot" aria-label="Unsaved changes" />
        )}
        {about && <span className="file-about">{about}</span>}
      </button>
    );
  }
  function matchSummary() {
    if (!matches.length)
      return query ? "No matching files." : "No unsaved files.";
    if (matches.length === 1)
      return enterPath ? "1 file · Enter to open" : "1 match";
    return enterPath
      ? `${matches.length} matches · Enter opens exact path`
      : `${matches.length} matches`;
  }
  function search(value: string) {
    setFileQuery(value);
    setFileLimit(200);
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const { key, target, currentTarget } = event;
    if (!isPlainKey(event) || !(target instanceof HTMLElement)) return;
    if (key === "Escape" && onClose && !query) return;
    if (target.matches(".file-search")) {
      if (event.repeat) return;
      if (key === "Enter" && enterPath) {
        event.preventDefault();
        onOpen(enterPath);
      } else if (key === "Escape" && query) {
        event.preventDefault();
        search("");
      }
      if (key !== "ArrowDown") return;
    } else if (!target.matches(".file-row")) return;
    if (!["ArrowDown", "ArrowUp", "Escape", "Home", "End"].includes(key))
      return;
    // Folder grouping can put rows in a different order from the matches.
    const items = Array.from(
      currentTarget.querySelectorAll<HTMLElement>(".file-search, .file-row"),
    );
    // The search field precedes the first displayed file.
    let next: HTMLElement | undefined;
    if (key === "Escape") next = canSearch ? items[0] : undefined;
    else if (key === "Home") next = items[canSearch ? 1 : 0];
    else if (key === "End") next = items.at(-1);
    else next = items[items.indexOf(target) + (key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
  }
  // Its place is kept until something is known of it.
  if (!project) return <aside className="sidebar" hidden={architectureOpen} />;
  const workspace = project.workspace?.name ?? basename(project.root);
  // It stands in for the page then.
  const Frame = isScreen ? "main" : "aside";
  return (
    <Frame
      className={`sidebar ${onClose ? "as-screen" : ""}`}
      inert={modalOpen}
      hidden={architectureOpen}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) onClose?.();
      }}
    >
      {isScreen && <h1 className="sr-only">Designs</h1>}
      <div className="workspace-name">
        {/* The name takes the room the button leaves, cut short with an
            ellipsis (in full as its title); the button keeps its size. */}
        <div className="workspace-label">
          <strong title={workspace}>{workspace}</strong>
          <span>
            {project.files.length} design{" "}
            {project.files.length === 1 ? "file" : "files"}
          </span>
        </div>
        <IconButton label="New design file" onClick={onNewDesign}>
          +
        </IconButton>
        {onClose && (
          <Button bar onClick={onClose}>
            Close
          </Button>
        )}
      </div>
      <div
        ref={list}
        className="file-list"
        role={isThere ? "navigation" : undefined}
        aria-label={isThere ? "Design files" : undefined}
        onKeyDown={navigate}
      >
        {canSearch && (
          <input
            className="file-search"
            data-filter
            title="Filter (/)"
            aria-label="Find design files"
            placeholder="Find a design file…"
            value={fileQuery}
            onChange={(e) => search(e.target.value)}
          />
        )}
        {(draftPaths.size > 0 || unsavedOnly) && (
          <label className="auto-label file-filter">
            <input
              type="checkbox"
              checked={unsavedOnly}
              onChange={(e) => {
                setFilterPaths(e.target.checked ? draftPaths : null);
                setFileLimit(200);
              }}
            />
            Unsaved only
          </label>
        )}
        <div
          aria-live="polite"
          role={query || unsavedOnly ? "status" : undefined}
        >
          {(query || unsavedOnly) && (
            <p className="file-filter">{matchSummary()}</p>
          )}
        </div>
        {pinned && (
          <div className="file-folder">
            <div className="file-folder-name">Current file</div>
            {fileButton(file, file)}
          </div>
        )}
        {needed.length > 0 && (
          <div className="file-folder">
            <div className="file-folder-name">Look at these first</div>
            <ul className="file-folder-files" aria-label="Look at these first">
              {needed.map(({ path }) => (
                <li key={path}>{fileButton(path, path, true)}</li>
              ))}
            </ul>
          </div>
        )}
        {folders.map(([folder, files]) => (
          <div key={folder} className="file-folder">
            {folder && <div className="file-folder-name">{folder}/</div>}
            <ul
              className="file-folder-files"
              aria-label={`${folder || "Project"} files`}
            >
              {files.map((f) => (
                <li key={f.path}>{fileButton(f.path)}</li>
              ))}
            </ul>
          </div>
        ))}
        {nextFile && (
          <Button
            onClick={(event) => {
              pageFocus.current =
                event.detail === 0 ? nextFile.path : undefined;
              setFileLimit((n) => n + 200);
            }}
          >
            Show 200 more files
          </Button>
        )}
      </div>
    </Frame>
  );
}

function samePaths(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const path of a) if (!b.has(path)) return false;
  return true;
}

/** Files under their folder, the project root's first, in the given order. */
function byFolder<T extends { path: string }>(files: readonly T[]) {
  const folders = new Map<string, T[]>();
  for (const f of files) {
    const folder = f.path.includes("/")
      ? f.path.slice(0, f.path.lastIndexOf("/"))
      : "";
    const group = folders.get(folder);
    if (group) group.push(f);
    else folders.set(folder, [f]);
  }
  return [...folders].sort(([a], [b]) => (a ? (b ? 0 : 1) : b ? -1 : 0));
}
