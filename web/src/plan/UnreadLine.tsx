// SPDX-License-Identifier: MIT
// Where a part of the plan stands in the place of all of it: that the plan
// could not be read again, and that this is from before.
import { useUnreadHere } from "../plan-unread";
import { FromBefore } from "../ui/Awaited";

export function UnreadLine() {
  const unread = useUnreadHere(true);
  return (
    unread && (
      <FromBefore
        what="the plan"
        isOther={unread.isOther}
        error={unread.why}
        onRetry={unread.again}
      />
    )
  );
}
