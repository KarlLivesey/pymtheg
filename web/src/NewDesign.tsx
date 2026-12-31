// SPDX-License-Identifier: MIT
// A design begins with what it is about: that is its first line, what its file
// is called, and its line in the list. What it begins with comes second.
import { useEffect, useEffectEvent, useId, useState } from "react";
import { aboutLongest } from "../../src/language/about";
import {
  defaultRecipeOptions,
  recipes,
  recipeSource,
  type RecipeFormDraft,
  type RecipeId,
  type RecipeOptions,
} from "../../src/editing/recipes";
import type { InterfaceContext } from "../../src/editing/interface-builder";
import { identity } from "../../src/shared/identity-values";
import { fileNamed, wordsIn } from "./file-names";
import { aboutFirst, RecipeFields, type RecipeDraft } from "./RecipeForm";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { useStaysOpen } from "./ui/useStaysOpen";
import { useDraftState, type DraftUpdate } from "./useDraftUpdate";
import "./new-design.css";

/** Each as the question one has. */
const ways: Record<RecipeId, [what: string, asks: string]> = {
  blank: ["Nothing yet", "I put it together myself."],
  work: ["Something done again and again", "How many calls does it come to?"],
  decision: ["A rule", "Who may, and when?"],
  retry: ["A request that is sent twice", "Is it then done twice?"],
  resource: [
    "Something opened and closed again",
    "Is it closed on every way out?",
  ],
  uncertain: ["An answer that never comes", "What do we know then?"],
  component: ["What goes in and what comes out", "Without how it is done."],
};
const order = Object.keys(ways) as RecipeId[];
const haveFields: ReadonlySet<RecipeId> = new Set([
  "work",
  "decision",
  "retry",
  "component",
]);

export function NewDesign({
  onClose,
  onCreate,
  existingPaths,
  projectTypes = [],
  initialDraft,
  onDraft,
  typeCatalogue = { status: "ready", message: "" },
  onReloadTypes,
}: {
  initialDraft?: RecipeFormDraft | null;
  typeCatalogue?: {
    status: "idle" | "loading" | "ready" | "error";
    message: string;
  };
  onReloadTypes?: () => void;
  onDraft: (draft: RecipeFormDraft) => void;
  onClose: () => void;
  existingPaths: string[];
  projectTypes?: InterfaceContext["types"];
  onCreate: (draft: RecipeDraft) => Promise<void>;
}) {
  const [id, setId] = useState<RecipeId>(initialDraft?.id ?? "blank");
  const [about, setAbout] = useState(initialDraft?.about ?? "");
  /** Nothing was said of it when it was opened. */
  const [isFresh] = useState(!wordsIn(about));
  const [options, setOptions, readOptions] = useDraftState<RecipeOptions>(
    initialDraft?.options ?? defaultRecipeOptions,
  );
  /** Where somebody has said it: else it follows from the rest. */
  const [writtenPath, setPath] = useState(initialDraft?.path || undefined);
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  useStaysOpen(isBusy);
  const form = useId();
  const recipe = recipes.find((one) => one.id === id)!;
  const path =
    writtenPath ??
    fileNamed(
      about,
      existingPaths,
      identity.extension,
      recipe.filename.slice(0, -identity.extension.length),
    );
  const reportDraft = useEffectEvent(onDraft);
  useEffect(
    () =>
      reportDraft({
        id,
        options,
        about,
        path: writtenPath ?? "",
        choosing: true,
      }),
    [id, options, about, writtenPath],
  );
  const context = { file: path, types: projectTypes };
  let text = "";
  try {
    text = aboutFirst(about, recipeSource(id, options, context));
  } catch {
    /* Said at the button; what is half written stays. */
  }
  async function create() {
    setError("");
    setIsBusy(true);
    try {
      const options = readOptions();
      await onCreate({
        id,
        options,
        path,
        about,
        source: aboutFirst(about, recipeSource(id, options, context)),
        context,
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsBusy(false);
    }
  }
  const creating = isBusy ? "Creating…" : undefined;
  return (
    <Dialog
      wide
      title="What is the design about?"
      onClose={() => {
        if (!isBusy) onClose();
      }}
      actions={
        <>
          <Button reason={creating} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={form}
            look="primary"
            reason={
              creating ??
              (!path.trim()
                ? "First say what its file is called"
                : text
                  ? undefined
                  : "First finish what stands in the fields")
            }
          >
            {creating ?? "Create and check"}
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="new-design"
        // One that is resumed has all it needs: Enter would send it.
        data-wanted={isFresh ? undefined : true}
        tabIndex={-1}
        data-type-catalogue={typeCatalogue.status}
        // A held Enter, from the button that led here, creates nothing.
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.repeat) event.preventDefault();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!isBusy && text && path.trim()) void create();
        }}
      >
        <Field
          label="In one sentence"
          hint="It is the first line of the design, and its line in the list."
        >
          <input
            className="text-input"
            data-wanted={isFresh || undefined}
            value={about}
            maxLength={aboutLongest}
            placeholder="for example: The money may be taken after the customer has cancelled."
            onChange={(event) => setAbout(event.target.value)}
            onKeyDown={(event) => {
              // Pressed once too often it creates nothing: the button does.
              if (event.key === "Enter" && !wordsIn(about))
                event.preventDefault();
            }}
          />
        </Field>
        <FileName
          path={path}
          isWritten={writtenPath !== undefined}
          onPath={setPath}
        />
        <fieldset>
          <legend>Begin with</legend>
          {order.map((one) => (
            <div key={one} className="new-design-way">
              <label>
                <input
                  type="radio"
                  name="begin-with"
                  checked={id === one}
                  onChange={() => {
                    setId(one);
                    setError("");
                  }}
                />
                <span>
                  <strong>{ways[one][0]}</strong> <span>{ways[one][1]}</span>
                </span>
              </label>
              {id === one && (
                <WhatItNeeds
                  id={id}
                  options={options}
                  onChange={setOptions}
                  projectTypes={projectTypes}
                  typeCatalogue={typeCatalogue}
                  onReloadTypes={onReloadTypes}
                />
              )}
            </div>
          ))}
        </fieldset>
        <details>
          <summary>See its text</summary>
          <pre className="disk-preview">
            {text || "It is there once the fields are finished."}
          </pre>
        </details>
        {error && <p role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}

/** The fields of what it begins with, where that has some. */
function WhatItNeeds({
  id,
  options,
  onChange,
  projectTypes,
  typeCatalogue,
  onReloadTypes,
}: {
  id: RecipeId;
  options: RecipeOptions;
  onChange: DraftUpdate<RecipeOptions>;
  projectTypes: NonNullable<InterfaceContext["types"]>;
  typeCatalogue: { status: string; message: string };
  onReloadTypes: (() => void) | undefined;
}) {
  if (!haveFields.has(id)) return null;
  return (
    <div className="new-design-fields">
      {id === "component" && typeCatalogue.status === "loading" && (
        <p role="status">{typeCatalogue.message} You can go on meanwhile.</p>
      )}
      {id === "component" && typeCatalogue.status === "error" && (
        <div role="alert">
          <p>
            The types of the project could not be read. {typeCatalogue.message}
          </p>
          <Button onClick={onReloadTypes}>Recheck project types</Button>
        </div>
      )}
      <RecipeFields
        id={id}
        options={options}
        projectTypes={projectTypes}
        onChange={onChange}
      />
    </div>
  );
}

/** What it is kept as, and another name for it. */
function FileName({
  path,
  isWritten,
  onPath,
}: {
  path: string;
  isWritten: boolean;
  onPath: (path: string) => void;
}) {
  if (isWritten)
    return (
      <Field label="Its file" hint="Folders that are not there are made.">
        <input
          className="text-input"
          aria-label="Design file name"
          autoFocus
          value={path}
          onChange={(event) => onPath(event.target.value)}
        />
      </Field>
    );
  return (
    <p className="muted">
      It is kept as <code>{path}</code>.{" "}
      <button type="button" className="text-link" onClick={() => onPath(path)}>
        Call it something else
      </button>
    </p>
  );
}
