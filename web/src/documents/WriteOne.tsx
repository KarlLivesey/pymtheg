// SPDX-License-Identifier: MIT
// A document of one's own begins with what it is about.
import { useId, useState, type Ref } from "react";
import { fileNamed, wordsIn } from "../file-names";
import { SaveButton } from "../SaveButton";
import { Button } from "../ui/Button";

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
  const about = wordsIn(title),
    path = fileNamed(about, paths, ".md", "document");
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
