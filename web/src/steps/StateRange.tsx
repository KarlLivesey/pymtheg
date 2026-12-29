// SPDX-License-Identifier: MIT
// From where to where a number that is kept may go: both ends at once, and
// what is typed stays until it is applied.
import type { DesignBlock } from "../../../src/studio/block-document";
import { applyRangeDraft } from "../../../src/studio/range-data";
import type { BlockCards } from "../BlockEditorContext";
import { StateRangeEditor } from "../StateRangeEditor";

const mostDrafts = 32;

export function StateRange({
  cards: { props, editable, structure, setError },
  block,
  range,
}: {
  cards: BlockCards;
  block: DesignBlock;
  range: NonNullable<DesignBlock["numericRange"]>;
}) {
  const isThis = (one: { file: string; key: string }) =>
    one.file === props.file && one.key === range.key;
  return (
    <StateRangeEditor
      key={range.key}
      file={props.file}
      range={range}
      draft={props.rangeDrafts.find(isThis)}
      disabled={!editable}
      onDraft={(draft) => {
        const others = props.rangeDrafts.filter((one) => !isThis(one));
        if (draft && others.length >= mostDrafts) {
          setError(
            "There are 32 unfinished range edits. Apply or discard one before starting another.",
          );
          return;
        }
        props.onRangeDrafts((old) => [
          ...old.filter((one) => !isThis(one)),
          ...(draft ? [draft] : []),
        ]);
      }}
      onApply={async (draft) => {
        if (
          await structure(
            (doc) => applyRangeDraft(doc, draft),
            { blockId: block.id, action: "range-min" },
            false,
          )
        )
          props.onRangeDrafts((old) =>
            old.filter(
              (one) => one.file !== props.file || one.key !== draft.key,
            ),
          );
      }}
    />
  );
}
