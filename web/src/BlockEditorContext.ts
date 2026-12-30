// SPDX-License-Identifier: MIT
import type {
  BlockDocument,
  BlockField,
} from "../../src/studio/block-document";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { RangeDraft } from "../../src/studio/range-data";
import type { FocusTarget } from "./BlockEditorFocus";
import type { EditHistory } from "./Editor";

export interface BlockEditorProps {
  file: string;
  /** Told where to say how the design stands. */
  standsAt: (place: HTMLElement | null) => void;
  runId: string | undefined;
  value: string;
  readonly: boolean;
  /** What was found in the text as it is. */
  report: Report | undefined;
  onTrace: (propertyId: string) => void;
  onJump: (span: Span) => void;
  /** Whether there is something to take back, or to do again. */
  history: EditHistory | undefined;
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
  /** The step or declaration that shows what can be changed, by its ID. */
  chosen: [string | null, (id: string | null) => void];
  changeField: (field: BlockField, value: string) => void;
  /** Applies a source edit, checks it, and moves focus to `target`. */
  structure: (
    /** None: nothing changes, and who asked has said why. */
    make: (doc: BlockDocument) => string | Promise<string | null>,
    target?: FocusTarget,
    /** Ended when it is not wanted any more. */
    signal?: AbortSignal,
  ) => Promise<true | undefined>;
  disclosure: (id: string) => {
    open: boolean;
    onClick: (event: React.MouseEvent<HTMLDetailsElement>) => void;
    onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => void;
  };
  callChoices: Choices<string>;
  resourceTypes: Choices<string>;
  resourceSteps: Choices<{ name: string; state: string }>;
}
