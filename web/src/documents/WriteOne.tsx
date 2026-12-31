// SPDX-License-Identifier: MIT
// A document of one's own begins with what it is about.
import { useId, useState, type Ref } from "react";
import { SaveButton } from "../SaveButton";
import { Button } from "../ui/Button";

const signs = new Intl.Segmenter(undefined, { granularity: "grapheme" }),
  longest = 80;
/** "How we deliver" is kept as how-we-deliver.md, or -2 where that is here, in
 * whatever letters: Delivery.md and delivery.md are one file on many
 * machines. */
function pathFor(title: string, taken: ReadonlySet<string>) {
  const words = title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-"),
    cut = Array.from(signs.segment(words), ({ segment }) => segment)
      .slice(0, longest)
      .join(""),
    name = cut.replace(/^-|-$/g, "") || "document",
    here = new Set(Array.from(taken, (path) => path.toLowerCase()));
  let path = `${name}.md`;
  for (let i = 2; here.has(path); i++) path = `${name}-${i}.md`;
  return path;
}

export function WriteOne({
  top,
  paths,
  onBegin,
  onBring,
  onCancel,
}: {
  top: Ref<HTMLHeadingElement>;
  paths: ReadonlySet<string>;
  onBegin: (path: string, text: string) => void;
  onBring: () => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const field = useId();
  const about = title.trim(),
    path = pathFor(about, paths);
  return (
    <form
      className="bring-documents"
      aria-label="Write a document"
      onSubmit={(event) => {
        event.preventDefault();
        if (about) onBegin(path, `# ${about}\n\n`);
      }}
    >
      <h2 ref={top} tabIndex={-1}>
        Write a document
      </h2>
      <label htmlFor={field}>What is it about?</label>
      <input
        id={field}
        className="text-input"
        value={title}
        maxLength={160}
        placeholder="for example: How we deliver"
        onChange={(event) => setTitle(event.target.value)}
      />
      <p className="muted">
        {about ? (
          <>
            It is kept as <code>{path}</code>. You can change that.
          </>
        ) : (
          "Its name as a file follows from that."
        )}
      </p>
      <div className="bring-end">
        <span className="bring-other">
          <Button look="quiet" onClick={onBring}>
            Bring files instead
          </Button>
        </span>
        <span className="bring-do">
          <Button onClick={onCancel}>Cancel</Button>
          <SaveButton
            look="primary"
            type="submit"
            reason={about ? undefined : "Say first what it is about"}
          >
            Begin
          </SaveButton>
        </span>
      </div>
    </form>
  );
}
