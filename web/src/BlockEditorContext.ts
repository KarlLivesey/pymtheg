// SPDX-License-Identifier: MIT
import type {
  BlockDocument,
  BlockField,
} from "../../src/studio/block-document";
import type { RangeDraft } from "../../src/studio/range-data";
import type { FocusTarget } from "./BlockEditorFocus";

export interface BlockEditorProps {
  file: string;
  runId: string | undefined;
  value: string;
  readonly: boolean;
  range: { start: number; end: number } | null;
  onChange: (text: string) => void;
  rangeDrafts: RangeDraft[];
  onRangeDrafts: (update: (old: RangeDraft[]) => RangeDraft[]) => void;
  /** The one to go to, by its key. */
  askedRange: string | undefined;
  onRangeShown: () => void;
  onCheck: () => void;
  onText: (start?: number) => void;
  onInterface: (symbolId: string) => void;
  onType: (symbolId: string) => void;
  onResource: (symbolId: string) => void;
  onOperation: (symbolId: string) => void;
  onCreate: () => void;
  onUndo: () => void;
  onRedo: () => void;
  appliedFocus?:
    | { file: string; text: string; name?: string | undefined }
    | undefined;
  onAppliedFocus?: (() => void) | undefined;
}

type Choices<T> = [
  Record<string, T>,
  React.Dispatch<React.SetStateAction<Record<string, T>>>,
];

/** What the block cards read and change while the editor renders them. */
export interface BlockCards {
  props: BlockEditorProps;
  editable: boolean;
  setError: (message: string) => void;
  changeField: (field: BlockField, value: string) => void;
  /** Applies a source edit, checks it, and moves focus to `target`. */
  structure: (
    make: (doc: BlockDocument) => string,
    target?: FocusTarget,
    format?: boolean,
  ) => Promise<true | undefined>;
  disclosure: (id: string) => {
    open: boolean;
    onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => void;
  };
  callChoices: Choices<string>;
  resourceTypes: Choices<string>;
  resourceSteps: Choices<{ name: string; state: string }>;
}
