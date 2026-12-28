// SPDX-License-Identifier: MIT
import { Button } from "./Button";
import { Empty } from "./Empty";

/** What an empty place needs to know before it offers anything. */
export interface Offers {
  autoFocus?: boolean;
  /** An earlier version of the plan is shown, to which nothing is added: leads
   * to the current one. */
  past?: (() => void) | undefined;
}

/** An empty place in an earlier version of the plan. */
export const EmptyThen = ({ of, onNow }: { of: string; onNow: () => void }) => (
  <Empty title={`There were no ${of} then`}>
    <p>You see an earlier version of the plan.</p>
    <Button look="primary" onClick={onNow}>
      Show the current version
    </Button>
  </Empty>
);
