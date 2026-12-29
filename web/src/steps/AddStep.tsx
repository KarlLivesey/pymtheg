// SPDX-License-Identifier: MIT
import {
  putStep,
  addResourceStep,
  createResourceStep,
  type BlockDocument,
  type BlockSection,
  type DesignBlock,
} from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import { insertedBlock } from "../BlockEditorFocus";

/** The steps one can add at the end of a part, or put where a question stands
 * (`over`): that is one edit, and one Undo takes it back. */
export function AddStep({
  cards,
  document,
  section,
  over,
  words = "Add a step",
}: {
  cards: BlockCards;
  document: BlockDocument;
  section: BlockSection;
  over?: { step: DesignBlock; index: number };
  words?: string;
}) {
  const { editable, structure, disclosure } = cards;
  // Only what is there already at that place.
  const resources = section.resources.filter(
    ({ from }) => !over || from <= over.index,
  );
  const [callChoices, setCallChoices] = cards.callChoices;
  const [resourceTypes, setResourceTypes] = cards.resourceTypes;
  const [resourceSteps, setResourceSteps] = cards.resourceSteps;
  const resourceStep = resourceSteps[section.id];
  const selectedResource = resources.find(
    (resource) => resource.name === resourceStep?.name,
  );
  const target = over
    ? { blockId: `${section.id}/${over.index}` }
    : insertedBlock(section);
  const options = (
    <div className="visual-add-options">
      {(
        [
          ...(over
            ? []
            : [["Open question", 'unknown "What should happen here?";']]),
          [
            "Decision",
            'if unknown "Choose the condition" {\n  unknown "What happens when true?";\n} else {\n  unknown "What happens otherwise?";\n}',
          ],
          [
            "Repeat",
            'for item in unknown "How many repetitions?" {\n  unknown "What happens each time?";\n}',
          ],
          ["Return a result", 'return unknown "Choose the result";'],
        ] as [string, string][]
      ).map(([label, source]) => (
        <button
          type="button"
          className="button secondary"
          disabled={!editable}
          key={label}
          onClick={() =>
            void structure(
              (doc) => putStep(doc.text, section, source, over?.step),
              target,
            )
          }
        >
          {label}
        </button>
      ))}
      {document.calls.length > 0 && (
        <div className="visual-call-add">
          <label>
            Call
            <select
              aria-label="Call"
              value={callChoices[section.id] ?? ""}
              onChange={(e) =>
                setCallChoices((old) => ({
                  ...old,
                  [section.id]: e.target.value,
                }))
              }
              disabled={!editable}
            >
              <option value="">Choose what to call</option>
              {document.calls.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button secondary"
            disabled={!editable || !callChoices[section.id]}
            onClick={() =>
              void structure((doc) => {
                const call = doc.calls.find(
                  (c) => c.name === callChoices[section.id],
                );
                if (!call)
                  throw Error("Choose a currently available component.");
                let binding = "callResult",
                  n = 1;
                while (doc.text.includes(binding)) binding = `callResult${n++}`;
                return putStep(
                  doc.text,
                  section,
                  `call ${call.name}(${call.params.map((p) => `${p.mode === "value" ? "" : p.mode + " "}unknown ${JSON.stringify("Choose " + p.name)}`).join(", ")})${call.returnsUnit ? "" : ` as ${binding}`};`,
                  over?.step,
                );
              }, target)
            }
          >
            Call it
          </button>
          <small>
            What it needs stays open until you say it. What comes back is
            decided in a step after it.
          </small>
        </div>
      )}
      {document.resourceTypes.length > 0 && (
        <div className="visual-call-add">
          <label>
            Resource to create
            <select
              aria-label="Resource to create"
              value={resourceTypes[section.id] ?? ""}
              disabled={!editable}
              onChange={(e) =>
                setResourceTypes((old) => ({
                  ...old,
                  [section.id]: e.target.value,
                }))
              }
            >
              <option value="">Choose a resource type…</option>
              {document.resourceTypes.map((resource) => (
                <option key={resource.name} value={resource.name}>
                  {resource.name} · starts in {resource.initial}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button secondary"
            disabled={!editable || !resourceTypes[section.id]}
            onClick={() =>
              void structure(
                (doc) =>
                  createResourceStep(
                    doc,
                    section,
                    resourceTypes[section.id]!,
                    over?.step,
                  ),
                target,
              )
            }
          >
            Create resource
          </button>
          <small>
            Creates a local name and a cleanup obligation. It does not add
            cleanup automatically.
          </small>
          {document.resourceTypeCount > document.resourceTypes.length && (
            <small>
              Showing the first 100 resource types. Use Text for other
              definitions.
            </small>
          )}
        </div>
      )}
      {resources.length > 0 && (
        <div className="visual-call-add">
          <label>
            Resource to change
            <select
              aria-label="Resource to change"
              value={resourceStep?.name ?? ""}
              disabled={!editable}
              onChange={(e) =>
                setResourceSteps((old) => ({
                  ...old,
                  [section.id]: { name: e.target.value, state: "" },
                }))
              }
            >
              <option value="">Choose an in-scope resource…</option>
              {resources.map((resource) => (
                <option key={resource.name} value={resource.name}>
                  {resource.name} · {resource.resource}
                </option>
              ))}
            </select>
          </label>
          <label>
            New state
            <select
              aria-label="New state"
              value={resourceStep?.state ?? ""}
              disabled={!editable || !selectedResource}
              onChange={(e) =>
                setResourceSteps((old) => ({
                  ...old,
                  [section.id]: {
                    name: resourceStep!.name,
                    state: e.target.value,
                  },
                }))
              }
            >
              <option value="">Choose a declared state…</option>
              {selectedResource?.states.map((state) => (
                <option key={state} value={state}>
                  {state}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button secondary"
            disabled={!editable || !selectedResource || !resourceStep?.state}
            onClick={() =>
              void structure(
                (doc) =>
                  addResourceStep(
                    doc,
                    section,
                    resourceStep!.name,
                    resourceStep!.state,
                    over?.step,
                  ),
                target,
              )
            }
          >
            Add state change
          </button>
          <small>
            The checker assesses legal transitions and ownership. State changes
            may require an effect in “Edit inputs and output”.
          </small>
          {section.resourceCount > section.resources.length && (
            <small>
              Showing the first 100 in-scope resources. Use Text for the rest.
            </small>
          )}
          {selectedResource &&
            selectedResource.stateCount > selectedResource.states.length && (
              <small>
                Showing the first 100 declared states. Use Text for the rest.
              </small>
            )}
        </div>
      )}
    </div>
  );
  if (over)
    return (
      <div className="step-instead" role="group" aria-label="Decide it">
        <p>What happens here instead?</p>
        {options}
      </div>
    );
  return (
    <details className="visual-add" {...disclosure(section.id)}>
      <summary>{words}</summary>
      {options}
    </details>
  );
}
