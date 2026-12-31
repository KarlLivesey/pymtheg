// SPDX-License-Identifier: MIT
import { useContext } from "react";
import { LeftOut, PartsLeftOut } from "../LeftOut";

/** Who gets what is sent, for beside the button that sends it. */
export function WhoReads({
  photos = 0,
  isYetTo,
  withChoice,
}: {
  photos?: number;
  isYetTo?: boolean;
  /** There are choices, and this goes along with one. */
  withChoice?: boolean;
}) {
  const leftOut = useContext(LeftOut),
    [they, go, stay] =
      photos === 1 ? ["photo", "goes", "stays"] : ["photos", "go", "stay"];
  if (leftOut?.all !== undefined)
    return (
      <>
        It stays on this machine: Git leaves out <code>{leftOut.all}</code>{" "}
        here.
        {withChoice && " Your words go along with a choice."}
      </>
    );
  if (leftOut)
    return (
      <>
        Git leaves out a part of what is written here:{" "}
        <PartsLeftOut parts={leftOut.parts} />.
        {withChoice && " Your words go along with a choice."}
        {photos > 0 && ` The ${they} ${stay} on this machine.`}
      </>
    );
  const all = `All who have the project ${isYetTo ? "will read" : "read"} it.`;
  if (!photos)
    return withChoice ? `${all} Your words go along with a choice.` : all;
  return `${all} The ${they} ${withChoice ? `${go} along with a choice, and ${stay}` : stay} on this machine.`;
}
