// SPDX-License-Identifier: MIT
// What was said about code, where the code is seen: at a line of a
// declaration, about a whole file, and at a record's link to a declaration.
// The code shown can be older than the file. So a line is known here by its
// words as well: one line of the whole file has them, and one of these.
import type { SaidRow } from "../../../src/architecture/said-about";
import { linesOfWords } from "../../../src/shared/line-words";
import type { SymbolSource } from "../../../src/studio/code-graph-detail";
import type { SaidPage } from "../../../src/studio/questions-protocol";
import { usePanelRead } from "../usePanelRead";
import { QuestionSign } from "./QuestionSign";
import { SaidList, threadOf } from "./SaidRows";
import { useSaidIn, whereIn } from "./SaidInFile";

interface SaidAt {
  row: SaidRow;
  /** Its line in the code that is shown. */
  line: number;
}
type Code = Pick<SymbolSource, "file" | "line" | "text">;

function saidWithin(said: SaidPage | null, code: Code): SaidAt[] {
  const known = (said?.items ?? []).flatMap((row) =>
    (row.places ?? []).flatMap(({ path, line, text }) =>
      path === code.file && line !== undefined && text !== undefined
        ? [{ row, text }]
        : [],
    ),
  );
  if (!known.length) return [];
  const lines = linesOfWords(
    code.text.split(/\r?\n/),
    known.map(({ text }) => text),
  );
  return known.flatMap(({ row, text }) => {
    const at = lines.get(text)!;
    return at.length === 1 ? [{ row, line: code.line + at[0]! - 1 }] : [];
  });
}

/** The threads about these lines, and a sign for each line that has some. */
export function useSaidAt(code: Code | undefined, round: number) {
  const said = useSaidIn(code ? [code.file] : null, round),
    here = code ? saidWithin(said, code) : [];
  return { here, you: said?.readAs ?? null };
}

export const SaidAtLines = ({
  list,
  here,
  you,
}: {
  list: string;
  here: readonly SaidAt[];
  you: string | null;
}) => (
  <SaidList
    list={list}
    rows={[...new Set(here.map(({ row }) => row))]}
    you={you}
    where={(row) =>
      here
        .filter((one) => one.row === row)
        .map(({ line }) => `line ${line.toLocaleString("en")}`)
        .join(", ")
    }
  />
);

/** Beside a line's number. The titles above are the way for the keyboard. */
export function SaidFlag({ rows }: { rows: readonly SaidRow[] }) {
  return (
    <a
      className="said-flag"
      href={threadOf(rows[0]!.question)}
      title={rows.map(({ title }) => title).join("\n")}
      tabIndex={-1}
      aria-hidden="true"
    >
      <QuestionSign
        isFeedback
        look={rows.some((row) => row.waitsForYou) ? "yours" : "others"}
      />
    </a>
  );
}

/** All that was said in a file, on its own page in Code. */
export function SaidOfFile({ file, round }: { file: string; round: number }) {
  const said = useSaidIn([file], round);
  if (!said?.items.length) return null;
  return (
    <section className="said-about" aria-label="Said about it">
      <h3>Said about it</h3>
      <SaidList
        list={file}
        rows={said.items}
        you={said.readAs}
        where={(row) => whereIn(row, file)}
      />
    </section>
  );
}

/** Below a record's link: what was said of a line of that declaration. */
export function SaidOfLink({
  symbol,
  file,
  said,
  round,
}: {
  symbol: string;
  file: string;
  /** What was said in the files of the record's links. */
  said: SaidPage | null;
  round: number;
}) {
  // Its lines are read only where something is said of a line of its file.
  const isNear = !!said?.items.some(({ places }) =>
    places?.some(({ path, line }) => path === file && line !== undefined),
  );
  const { last } = usePanelRead<SymbolSource | null>(
    isNear ? `code-graph/source?id=${encodeURIComponent(symbol)}` : "",
    round,
  );
  const here = isNear && last ? saidWithin(said, last) : [];
  return <SaidAtLines list={symbol} here={here} you={said?.readAs ?? null} />;
}
