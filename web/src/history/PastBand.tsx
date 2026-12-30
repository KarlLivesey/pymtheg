// SPDX-License-Identifier: MIT
// Over an earlier version of the plan: that this is not the plan of today, the
// way back to where one came from, and taking the plan back to it.
import { useLayoutEffect, useRef } from "react";
import { moment } from "../home/moment";
import { Button } from "../ui/Button";
import { TakeBack } from "./TakeBack";

export function PastBand({
  revision,
  saved,
  branch,
  isFromHistory,
  onBack,
  onTakenBack,
}: {
  revision: string;
  /** When this one was saved, where that is known. */
  saved: string | undefined;
  /** Where the plan of today did not come from it: its name. What to do with it
   * is said on its page. */
  branch: string | undefined;
  /** One came from a line of what changed: back leads there. */
  isFromHistory: boolean;
  onBack: () => void;
  onTakenBack: () => void;
}) {
  const band = useRef<HTMLDivElement>(null);
  // What lies fixed beside the list begins below it.
  useLayoutEffect(() => {
    const element = band.current!,
      page = element.parentElement!;
    const room = new ResizeObserver(() =>
      page.style.setProperty("--past-band", `${element.offsetHeight}px`),
    );
    room.observe(element, { box: "border-box" });
    return () => {
      room.disconnect();
      page.style.removeProperty("--past-band");
    };
  }, []);
  return (
    <div ref={band} className="past-band" role="status">
      <p>
        <strong>
          {branch !== undefined
            ? `“${branch}” is another line of this plan.`
            : saved
              ? `This is the plan as it was ${moment(saved)}, not as it is today.`
              : "This is an earlier version of the plan, not as it is today."}
        </strong>{" "}
        {branch !== undefined
          ? `It came with the history of another checkout${saved ? ` and was last saved ${moment(saved)}` : ""}.`
          : "Nothing can be changed in it."}
      </p>
      <Button onClick={onBack}>
        {isFromHistory
          ? "Back to what changed"
          : branch !== undefined
            ? "Back to the plan of today"
            : "Back to the current version"}
      </Button>
      {branch === undefined && (
        <TakeBack
          key={revision}
          revision={revision}
          saved={saved}
          branch={undefined}
          onDone={onTakenBack}
        />
      )}
    </div>
  );
}
