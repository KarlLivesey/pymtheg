// SPDX-License-Identifier: MIT
// The search over everything: a field in the first row that opens into one
// list. The focus stays in the field; the list is chosen in from there.
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { isApple, withMod } from "../ui/keys";
import {
  matchedLetters,
  matchPassage,
  maxSearchLength,
} from "../../../src/shared/search-match";
import {
  readAddress,
  writeAddress,
  type Address,
  type Place,
} from "../address";
import { searchedKinds } from "../../../src/shared/search-found";
import { signs } from "../Rail";
import { isComposing, pageStep } from "../search-keys";
import { Segmented } from "../ui/Segmented";
import { StateMark } from "../ui/StateMark";
import { studioCommands, type CommandActions } from "./commands";
import { commandRow, type FoundRow, type RowKind } from "./found-rows";
import { noteOpened, recentRows } from "./recent";
import { FoundWhy, type AskedWhy } from "./FoundWhy";
import { QuestionSign } from "../questions/QuestionSign";
import { useFoundList, type LookIn } from "./useFoundList";
import "./search.css";

const kinds: readonly (readonly [id: RowKind | "", title: string])[] = [
  ["", "All"],
  ["records", "Records"],
  ["documents", "Documents"],
  ["designs", "Designs"],
  ["code", "Code"],
  ["commands", "Commands"],
];
const retry = "Try again:";
/** The line that asks why, of what was typed. */
const whyRow = (query: string): FoundRow => ({
  ...commandRow(`Why “${query}”?`, () => {}),
  key: "why",
  word: "why",
  path: "what was decided and said",
});
const titleOf = (kind: RowKind | "") =>
  kinds.find(([id]) => id === kind)![1].toLowerCase();
/** The line that goes on from the place one is at to all there is. */
const everywhereRow = (query: string): FoundRow => ({
  ...commandRow(`Search everything for “${query}”`, () => {}),
  key: "everywhere",
  word: "",
});
/** The folder or file of the code that an address shows: none at the top of
 * the project, which is everything there is of it. */
const placeInCode = (address: Address | null) =>
  address?.view === "code" ? (address.file ?? address.folder ?? "") : "";
/** The kind a word begins to name, when it can be no other. */
function kindNamed(word: string): RowKind | undefined {
  const named = kinds.filter(
    ([id, title]) =>
      id && word.length > 1 && title.toLowerCase().startsWith(word),
  );
  return named.length === 1 ? (named[0]![0] as RowKind) : undefined;
}

export const searchKeys = withMod("K");

const glass = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.5 10.5 3.5 3.5" />
  </svg>
);
const doing = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="m6 4 4 4-4 4" />
  </svg>
);

interface Shared {
  /** The project's design files, as lines. */
  designs: readonly FoundRow[];
  place: Place;
  /** What Studio can do from here. */
  act: CommandActions;
  onAddress: (address: Address) => void;
  /** A declaration in a design file. */
  onDeclaration: (file: string, start: number) => void;
  onNewRecord: (title: string) => void;
  /** Counts what changed in the code index. */
  codeChanges: number;
}

export function SearchEverywhere({
  blocked,
  main,
  ...shared
}: Shared & {
  /** A dialog is open: its own keys count. */
  blocked: boolean;
  /** Where the focus goes once something has been opened. */
  main: RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const before = useRef<HTMLElement | null>(null);
  const start = () => {
    before.current = document.activeElement as HTMLElement | null;
    setOpen(true);
  };
  /** The focus goes back to where it was. */
  const back = () => {
    const to = before.current;
    (to?.isConnected && to !== document.body ? to : button.current)?.focus({
      preventScroll: true,
    });
  };
  const close = () => {
    setOpen(false);
    back();
  };
  // A text editor that has its own use for the key has it first: what it
  // does ends the event, or the key is not this one (Ctrl K on a Mac deletes
  // to the end of the line in every text there).
  const press = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (
      event.key.toLowerCase() !== "k" ||
      event.defaultPrevented ||
      event.altKey ||
      event.shiftKey ||
      event.metaKey !== isApple ||
      event.ctrlKey === isApple ||
      document.querySelector("dialog[open], [role=dialog], [role=menu]")
    )
      return;
    event.preventDefault();
    if (open) close();
    else start();
  });
  useEffect(() => {
    if (blocked) return;
    const pressed = (event: globalThis.KeyboardEvent) => press(event);
    document.addEventListener("keydown", pressed);
    return () => document.removeEventListener("keydown", pressed);
  }, [blocked]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="search-open"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-keyshortcuts={isApple ? "Meta+K" : "Control+K"}
        title={`Search everything (${searchKeys})`}
        onClick={start}
      >
        {glass}
        <span>Search everything</span>
        <kbd aria-hidden="true">{searchKeys}</kbd>
      </button>
      {open && (
        <SearchPanel
          {...shared}
          onClose={close}
          onLeave={() => setOpen(false)}
          onFollow={(address) => {
            setOpen(false);
            main.current?.focus({ preventScroll: true });
            shared.onAddress(address);
          }}
          onDone={(row) => {
            setOpen(false);
            const { opens } = row;
            if ("run" in opens) {
              // A dialog it opens gives the focus back to where it was.
              back();
              opens.run();
              return;
            }
            main.current?.focus({ preventScroll: true });
            if ("file" in opens) shared.onDeclaration(opens.file, opens.start);
            else {
              const { address } = opens;
              // What is shown already is no step.
              if (writeAddress(address) !== location.hash)
                shared.onAddress(address);
              noteOpened(row);
            }
          }}
        />
      )}
    </>
  );
}

function SearchPanel({
  designs,
  place,
  act,
  onNewRecord,
  codeChanges,
  onClose,
  onLeave,
  onFollow,
  onDone,
}: Omit<Shared, "onAddress" | "onDeclaration"> & {
  /** Given up: the focus goes back. */
  onClose: () => void;
  /** Left for something else on the page, which has the focus. */
  onLeave: () => void;
  /** Gone on to what an answer leads to. */
  onFollow: (address: Address) => void;
  onDone: (row: FoundRow) => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const chosenRow = useRef<HTMLDivElement>(null);
  const [recent] = useState(() =>
    recentRows(readAddress(location.hash) ?? { view: "home" }),
  );
  const commands = studioCommands(place, act);
  /** Where one was when it was opened: that is looked in first. */
  const [here] = useState(() => placeInCode(readAddress(location.hash)));
  const hereTitle = here.slice(here.lastIndexOf("/") + 1);
  const choices: readonly (readonly [id: LookIn, title: string])[] = here
    ? [["here", `In ${hereTitle}`], ...kinds]
    : kinds;
  const inWords = (kind: LookIn) => (kind === "here" ? here : titleOf(kind));
  /** Of what one asked why, and then of which of the several it fits: the
   * answer to the last stands in place of the list. */
  const [asks, setAsks] = useState<AskedWhy[]>([]);
  const asked = asks.at(-1);
  const { typed, list, failed, slow, index, type, again, move, choose, enter } =
    useFoundList({
      here,
      own: [...designs, ...commands.all],
      start: () => [...recent, ...commands.here],
      lead(query, more, none, silent, only) {
        if (silent.length)
          return [
            commandRow(
              `${retry} no answer for ${silent.map(titleOf).join(" and ")}`,
              () => {},
            ),
          ];
        const all = (name: string, view: "plan" | "documents") => ({
          ...commandRow(`${name} with “${query}”`, () => {}),
          opens: { address: { view, q: query } },
        });
        if (only === "here") return [everywhereRow(query)];
        const why = only ? [] : [whyRow(query)];
        return none
          ? [
              commandRow(`New record “${query}”`, () => onNewRecord(query)),
              ...why,
            ]
          : [
              ...(more.has("records") ? [all("All records", "plan")] : []),
              ...(more.has("documents")
                ? [all("All documents", "documents")]
                : []),
              ...why,
            ];
      },
      onOpen: (row) =>
        row.key === "why"
          ? setAsks([{ about: typed.query.trim(), title: typed.query.trim() }])
          : row.key === "everywhere"
            ? narrow("")
            : row.leads && row.name.startsWith(retry)
              ? again()
              : onDone(row),
    });
  const { query, only } = typed;
  const { rows, chosen, waiting, words } = list;
  const at = rows.findIndex(({ key }) => key === chosen);

  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    chosenRow.current?.scrollIntoView({ block: "nearest" });
  }, [chosen, asked]);
  // Newly indexed code belongs to an answer given while it was being read.
  const reindexed = useEffectEvent(() => {
    if (index && index !== "current" && words.length) again();
  });
  useEffect(() => reindexed(), [codeChanges]);
  const leave = useEffectEvent(onLeave);
  useEffect(() => {
    const outside = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) leave();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, []);

  function change(text: string) {
    // "code: pay" looks in code only.
    const [, word, rest] = /^\s*(\w+):(?!:)(?=.)\s*(.*)$/.exec(text) ?? [];
    const named = word && kindNamed(word.toLowerCase());
    setAsks([]);
    type(named ? { query: rest!, only: named } : { query: text, only });
  }
  function narrow(kind: LookIn, text = query) {
    setAsks([]);
    type({ query: text, only: kind });
    input.current?.focus({ preventScroll: true });
  }
  function backFromWhy() {
    if (asks.length === 1) input.current?.focus({ preventScroll: true });
    setAsks(asks.slice(0, -1));
  }
  function key(event: KeyboardEvent) {
    if (isComposing(event) || event.altKey || event.ctrlKey || event.metaKey)
      return;
    // Over an answer there is no list to choose in.
    if (asked && event.key !== "Escape") return;
    const does: Record<string, () => void> = {
      ArrowDown: () => move(1, true),
      ArrowUp: () => move(-1, true),
      PageDown: () => move(pageStep),
      PageUp: () => move(-pageStep),
      Enter: () => {
        if (!event.repeat) enter();
      },
      Escape: asked ? backFromWhy : onClose,
      Tab: () => {
        const named =
          !event.shiftKey &&
          (!only || only === "here") &&
          kindNamed(query.trim());
        if (named) return narrow(named, "");
        const now = choices.findIndex(([kind]) => kind === only);
        const step = event.shiftKey ? choices.length - 1 : 1;
        narrow(choices[(now + step) % choices.length]![0]);
      },
    };
    if (event.key === "Backspace" && only && !query) narrow("");
    else if (does[event.key]) does[event.key]!();
    else return;
    event.preventDefault();
    // The key has done its work here: no list or dialog behind takes it too.
    event.stopPropagation();
  }

  const option = (row: FoundRow) => (
    <Line
      key={row.key}
      id={`${id}-${rows.indexOf(row)}`}
      row={row}
      words={words}
      chosen={row.key === chosen}
      line={row.key === chosen ? chosenRow : undefined}
      onPoint={() => {
        if (row.key !== chosen || !list.still) choose(row.key);
      }}
      onPick={() => {
        choose(row.key);
        enter();
      }}
    />
  );
  const groups: [string, FoundRow[]][] = [
    ["Opened last", rows.filter((row) => row.kind !== "commands")],
    [
      only === "commands" ? "Commands" : "On this screen",
      rows.filter((row) => row.kind === "commands"),
    ],
  ];
  const found = rows.filter((row) => !row.leads),
    matches = found.length,
    isSimilar = matches > 0 && found.every((row) => row.similar);
  const done = words.length > 0 && !waiting.length;
  const nothing = done && !matches && !failed.length;
  /** How many kinds were asked. */
  const kindsAsked = only ? 1 : searchedKinds.length;
  // Said while it lasts: what is not known yet must not look like nothing.
  const asking =
    slow && waiting.length > 0
      ? `Still searching in ${waiting.map(titleOf).join(" and ")}…`
      : done && failed.length
        ? `No answer for ${failed.map(titleOf).join(" and ")}${matches || failed.length === kindsAsked ? "" : "; nothing found in the others"}.`
        : "";
  const said = nothing
    ? `Nothing ${only ? `in ${inWords(only)} ` : ""}matches “${query.trim()}”.`
    : done && isSimilar
      ? `Nothing is called ${query.trim()}. ${matches === 1 ? "This comes" : "These come"} close:`
      : !rows.length
        ? words.length
          ? ""
          : only
            ? `Type to search in ${inWords(only)}.`
            : "Type to find a record, a document, a design, code or a command."
        : "";
  const aboutCode =
    only && only !== "code" && only !== "here"
      ? ""
      : index === "updating"
        ? "Code is being indexed: more of it may be found in a moment."
        : index === "none"
          ? "The code is not indexed yet, so it cannot be searched."
          : "";
  return (
    <div
      ref={panel}
      className="search-panel"
      role="search"
      aria-label="Search everything"
      onMouseDown={(event) => {
        // The focus stays in the field.
        if (!asked && event.target !== input.current) event.preventDefault();
      }}
    >
      <div className="search-field">
        {glass}
        <input
          ref={input}
          role="combobox"
          aria-label="Search everything"
          aria-autocomplete="list"
          aria-expanded={!asked && rows.length > 0}
          aria-controls={!asked && rows.length ? id : undefined}
          aria-activedescendant={asked || at < 0 ? undefined : `${id}-${at}`}
          aria-describedby={`${id}-keys`}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={maxSearchLength}
          placeholder={
            only ? `Search in ${inWords(only)}` : "A name, an ID or a path"
          }
          value={query}
          onChange={(event) => change(event.target.value)}
          onKeyDown={key}
        />
        <button type="button" className="search-close" onClick={onClose}>
          <span>Close</span>
          <kbd aria-hidden="true">Esc</kbd>
        </button>
      </div>
      {!asked && (
        <Segmented
          label="Look in"
          options={choices}
          value={only}
          onChange={(kind) => narrow(kind)}
        />
      )}
      {asked && (
        <FoundWhy
          key={asked.about}
          asked={asked}
          onAsk={(next) => setAsks([...asks, next])}
          onBack={backFromWhy}
          onFollow={onFollow}
          onType={() => input.current?.focus({ preventScroll: true })}
        />
      )}
      {!asked && said && <p className="search-said">{said}</p>}
      {!asked && rows.length > 0 && (
        <div
          id={id}
          className="search-rows"
          role="listbox"
          aria-label="Found"
          aria-busy={waiting.length > 0}
        >
          {words.length
            ? rows.map(option)
            : groups.map(
                ([title, some]) =>
                  some.length > 0 && (
                    <div key={title} role="group" aria-label={title}>
                      <div className="search-group" aria-hidden="true">
                        {title}
                      </div>
                      {some.map(option)}
                    </div>
                  ),
              )}
        </div>
      )}
      {!asked && (aboutCode || asking) && (
        <p className="search-note">
          {asking} {aboutCode}
        </p>
      )}
      <p className="search-hints" id={`${id}-keys`}>
        {asked ? (
          <span>
            <kbd>Esc</kbd> back
          </span>
        ) : (
          <>
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> choose
            </span>
            <span>
              <kbd>Enter</kbd> open
            </span>
            <span>
              <kbd>Tab</kbd>{" "}
              {only === "here" ? "look in everything" : "look in one kind"}
            </span>
          </>
        )}
      </p>
      <p className="sr-only" role="status">
        {asked
          ? ""
          : asking
            ? `${asking} ${matches ? `${matches} found so far` : ""}`
            : done
              ? nothing || isSimilar
                ? said
                : `${matches} found`
              : ""}
      </p>
    </div>
  );
}

function Line({
  id,
  row,
  words,
  chosen,
  line,
  onPoint,
  onPick,
}: {
  id: string;
  row: FoundRow;
  words: readonly string[];
  chosen: boolean;
  line: RefObject<HTMLDivElement | null> | undefined;
  onPoint: () => void;
  onPick: () => void;
}) {
  const { kind, state, text, keys, word } = row,
    path = row.where ?? row.path ?? "";
  // Of a long name the part that matches is shown.
  const name =
    row.name.length > 60 ? matchPassage(row.name, words, 200) : row.name;
  const where =
    state?.word ??
    (kind === "code" && !("id" in row) && path.endsWith("/" + row.name)
      ? path.slice(0, -row.name.length - 1)
      : path === row.name
        ? ""
        : path);
  return (
    <div
      id={id}
      ref={line}
      role="option"
      aria-selected={chosen}
      className="search-row"
      data-leads={row.leads}
      // Only a pointer that moves chooses, not a list that moves under it.
      onPointerMove={onPoint}
      onClick={onPick}
    >
      <span className="search-mark">
        {state ? (
          <StateMark state={state}>{""}</StateMark>
        ) : row.key === "why" ? (
          <QuestionSign look="answered" />
        ) : kind === "commands" ? (
          doing
        ) : (
          signs[kind === "records" ? "plan" : kind]
        )}
      </span>
      <span className="search-name">
        {row.id && (
          <code>
            <Marked text={row.id} words={words} />
          </code>
        )}
        <span title={name === row.name ? undefined : row.name}>
          <Marked text={name} words={words} />
          {text && (
            <small>
              <Marked text={text} words={words} />
            </small>
          )}
        </span>
      </span>
      <span className="search-where">
        {keys ? (
          <kbd>{keys}</kbd>
        ) : (
          <bdi>
            <Marked text={where} words={state ? [] : words} />
          </bdi>
        )}
      </span>
      <span className="search-word">{word}</span>
    </div>
  );
}

/** `text` with what was typed made stronger. */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  if (!words.length || !text) return text;
  const on = matchedLetters(text, words);
  const pieces: { text: string; on: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = pieces.at(-1);
    if (last && last.on === on[i]) last.text += text[i];
    else pieces.push({ text: text[i]!, on: on[i]! });
  }
  return pieces.map((piece, i) =>
    piece.on ? (
      <mark key={i}>{piece.text}</mark>
    ) : (
      <Fragment key={i}>{piece.text}</Fragment>
    ),
  );
}
