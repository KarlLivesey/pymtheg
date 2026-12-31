// SPDX-License-Identifier: MIT
// The one way documents come in: which files, what adding them does, and adding
// them; or one is written.
import { useEffect, useRef, useState, type DragEvent, type Ref } from "react";
import { capacitySummary } from "../../../src/architecture/import-policy";
import { identity } from "../../../src/shared/identity-values";
import { SaveButton } from "../SaveButton";
import { Button } from "../ui/Button";
import { usePhone } from "../useCompactArchitecture";
import { answerFor } from "./answers";
import { ArchiveReview } from "./ArchiveReview";
import { addWords, countsOf, documentsOf, foundWords } from "./bringing";
import { Found, StaysOut } from "./Found";
import type { Source } from "./read-files";
import type { Bringing } from "./useBringing";
import { WhichStays } from "./WhichStays";
import { WriteOne } from "./WriteOne";
import "./bring-documents.css";

export function BringDocuments({
  bring,
  sources,
  paths,
  busy,
  onWrite,
  whyNoWriting,
  onCancel,
}: {
  bring: Bringing;
  sources: Source[];
  /** Those that are here. */
  paths: ReadonlySet<string>;
  busy: boolean;
  onWrite: (path: string, text: string) => void;
  whyNoWriting: string | undefined;
  onCancel: () => void;
}) {
  const [isWriting, setIsWriting] = useState(false);
  const top = useRef<HTMLHeadingElement>(null);
  useEffect(() => top.current?.focus(), [isWriting]);
  if (isWriting)
    return (
      <WriteOne
        top={top}
        paths={paths}
        onBegin={onWrite}
        onBring={() => setIsWriting(false)}
        onCancel={onCancel}
      />
    );
  const { preview, archive, stage, trouble, read, asked, choices } = bring;
  const counts = preview && countsOf(preview);
  const undecided = asked.filter(
    (one) => !answerFor(one, choices[one.path]),
  ).length;
  const isDecided = !undecided;
  const isBlocked = !!preview?.capacity?.blockedBy;
  const does = counts && isDecided ? addWords(counts) : "";
  /** Of a source that is brought again: what was decided is not asked anew. */
  const remembers = !!bring.source && asked.length > 0 && isDecided;
  const hasRead = !!(preview || archive || asked.length);
  // What was found stays where it is while something newer is read.
  const isStill = hasRead || !stage;
  const nothing =
    !stage && !trouble && read && !hasRead && !read.archive
      ? bring.root
        ? `Nothing in ${bring.root} can be read here.`
        : "None of them can be read here."
      : "";
  return (
    <section className="bring-documents" aria-label="Add documents">
      <h2 ref={top} tabIndex={-1}>
        {counts
          ? foundWords(
              counts,
              asked.length,
              undecided,
              bring.source && bring.source.label,
            )
          : asked.length
            ? `${documentsOf(asked.length)} to decide`
            : archive
              ? "An archive of a whole plan"
              : nothing ||
                (stage && bring.files.length ? stage : "Which files?")}
      </h2>
      {bring.isRecognised && isStill && (
        <p>
          They are taken for the ones that came from {bring.root} before.{" "}
          <button type="button" className="text-link" onClick={bring.deny}>
            It is another folder
          </button>
        </p>
      )}
      {bring.isOtherOfName && isStill && (
        <p>
          Another folder {bring.root} came before, with none of these documents.
          What came from it stays.
        </p>
      )}
      {bring.isAnew && isStill && (
        <p role="status">
          Something was saved here meanwhile. This is how it is now.
        </p>
      )}
      {trouble && <p role="alert">{trouble}</p>}
      {stage && !hasRead && bring.percent !== undefined && (
        <progress
          aria-label="Read of the large files"
          value={bring.percent}
          max={100}
        />
      )}
      {!stage && !hasRead && (
        <Choose
          bring={bring}
          // There is something else to do first: to read them once more.
          isSecond={bring.files.length > 0 && !nothing}
        />
      )}
      {asked.length > 0 && (
        <WhichStays
          conflicts={asked}
          choices={choices}
          onChoose={bring.decide}
          isRenewed={!!bring.source}
        />
      )}
      {counts && preview && (
        <Found
          bring={bring}
          counts={counts}
          preview={preview}
          asked={new Set(asked.map(({ path }) => path))}
        />
      )}
      {read && (hasRead || !stage) && (
        <StaysOut bring={bring} leftOut={read.leftOut} />
      )}
      {preview?.capacity && isBlocked && (
        <div role="alert">
          {capacitySummary(preview.capacity).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      {archive && <ArchiveReview archive={archive} />}
      {/* What one opened in it stays open while the files are read. */}
      {!archive && <More bring={bring} sources={sources} />}
      <div className="bring-end">
        {/* There is always room for it: nothing moves when it comes. */}
        <p className="muted" role="status">
          {stage && hasRead
            ? stage
            : undecided
              ? asked.length === 1
                ? "First say which one stays."
                : `First say which ones stay: ${undecided.toLocaleString("en")} of ${asked.length.toLocaleString("en")} are open.`
              : counts && !does && !stage && isDecided
                ? remembers
                  ? "Nothing changes here. That it stays so is remembered."
                  : "There is nothing to add."
                : ""}
        </p>
        <span className="bring-other">
          {hasRead || stage ? (
            <Again bring={bring} />
          ) : (
            <Button
              look="quiet"
              reason={whyNoWriting}
              onClick={() => setIsWriting(true)}
            >
              Write one instead
            </Button>
          )}
        </span>
        <span className="bring-do">
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          {archive ? (
            <SaveButton
              look="primary"
              disabled={busy}
              onClick={bring.addArchive}
            >
              Bring it all in
            </SaveButton>
          ) : hasRead && (does || remembers || undecided > 0 || stage) ? (
            <SaveButton
              look="primary"
              disabled={
                busy || !preview || !!stage || undecided > 0 || isBlocked
              }
              onClick={bring.add}
            >
              {does ||
                (remembers && counts ? "Let it stay so" : "Add documents")}
            </SaveButton>
          ) : bring.files.length > 0 && !stage && !hasRead && !nothing ? (
            <Button look="primary" onClick={bring.again}>
              Read them again
            </Button>
          ) : null}
        </span>
      </div>
    </section>
  );
}

const kinds = `.json,.md,.txt,.rst,.svg,.dot,.html,${identity.extension}`;

/** Asks for files or a folder. */
function Choose({ bring, isSecond }: { bring: Bringing; isSecond: boolean }) {
  const one = useRef<HTMLInputElement>(null),
    all = useRef<HTMLInputElement>(null);
  const [isOver, setIsOver] = useState(false);
  const isPhone = usePhone();
  function drop(event: DragEvent) {
    event.preventDefault();
    setIsOver(false);
    // A folder is told apart from a file only here.
    if (
      Array.from(event.dataTransfer.items).some(
        (item) => item.webkitGetAsEntry()?.isDirectory,
      )
    )
      return bring.refuse("Take “Choose a folder” for a folder.");
    bring.choose(Array.from(event.dataTransfer.files));
  }
  return (
    <>
      <div
        className="bring-drop"
        data-over={isOver || undefined}
        onDragOver={(event) => {
          event.preventDefault();
          setIsOver(true);
        }}
        onDragLeave={() => setIsOver(false)}
        onDrop={drop}
      >
        {!bring.needsFolder && (
          <Button
            look={isSecond ? "secondary" : "primary"}
            onClick={() => one.current?.click()}
          >
            Choose files
          </Button>
        )}
        <Button
          look={bring.needsFolder && !isSecond ? "primary" : "secondary"}
          onClick={() => all.current?.click()}
        >
          Choose a folder
        </Button>
        <span className="muted">
          {isPhone || bring.needsFolder ? "" : "or drop files here. "}
          Markdown, text, JSON.
        </span>
        <Chosen ref={one} label="Files to add" onChoose={bring.choose} />
        <Chosen
          ref={all}
          label="Folder to add"
          isFolder
          onChoose={(files) => bring.choose(files, true)}
        />
      </div>
      <p>
        They are copied. What changes in a file later comes in when you add it
        again.
      </p>
    </>
  );
}

function Chosen({
  ref,
  label,
  isFolder,
  onChoose,
}: {
  ref: Ref<HTMLInputElement>;
  label: string;
  isFolder?: boolean;
  onChoose: (files: File[]) => void;
}) {
  return (
    <input
      ref={ref}
      type="file"
      hidden
      aria-label={label}
      multiple
      {...(isFolder ? { webkitdirectory: "" } : { accept: kinds })}
      onChange={(event) => {
        onChoose(Array.from(event.target.files ?? []));
        // The same ones can be chosen again, once they were changed.
        event.target.value = "";
      }}
    />
  );
}

/** Other files instead of the ones that were read. */
function Again({ bring }: { bring: Bringing }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button look="quiet" onClick={() => input.current?.click()}>
        {bring.isFolder ? "Choose another folder" : "Choose other files"}
      </Button>
      <Chosen
        ref={input}
        label={bring.isFolder ? "Folder to add" : "Files to add"}
        isFolder={bring.isFolder}
        onChoose={(files) => bring.choose(files, bring.isFolder)}
      />
    </>
  );
}

/** What has a sound answer already. */
function More({ bring, sources }: { bring: Bringing; sources: Source[] }) {
  const isNew = !bring.source;
  return (
    <details className="bring-more">
      <summary>More</summary>
      {isNew && (
        <label>
          A name for where they come from
          <input
            className="text-input"
            value={bring.name}
            maxLength={160}
            placeholder={bring.root || "Files"}
            onChange={(event) => bring.setName(event.target.value)}
            onBlur={bring.takeName}
          />
        </label>
      )}
      {sources.length > 0 && (
        <label>
          They replace what came before from
          <select
            value={bring.renewed || (bring.source?.id ?? "")}
            onChange={(event) => {
              bring.setRenewed(event.target.value);
              if (!event.target.value) bring.deny();
            }}
          >
            <option value="">nothing: they are new</option>
            {sources.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {isNew && (
        <fieldset>
          <legend>Which files of a folder</legend>
          <p className="muted">
            One path or pattern a line, such as docs/** or **/*.md. What is left
            out wins. It is kept for the next time.
          </p>
          {(["include", "exclude"] as const).map((field) => (
            <label key={field}>
              {field === "include" ? "Only these" : "Not these"}
              <textarea
                rows={2}
                spellCheck={false}
                value={bring.patterns[field]}
                onChange={(event) =>
                  bring.setPatterns({
                    ...bring.patterns,
                    [field]: event.target.value,
                  })
                }
                onBlur={bring.takePatterns}
              />
            </label>
          ))}
        </fieldset>
      )}
    </details>
  );
}
