// SPDX-License-Identifier: MIT
import { Button } from "../ui/Button";
import type { Trouble } from "./useQuestionSave";

/** Why something was not saved, and the way to do it all the same. */
export function SaveTrouble({ trouble }: { trouble: Trouble | null }) {
  if (!trouble) return null;
  return (
    <div className="answer-trouble" role="alert">
      <p>{trouble.message}</p>
      {trouble.anyway && (
        <Button bar onClick={trouble.anyway}>
          {trouble.route === "take-back"
            ? "Take it back all the same"
            : "Change it all the same"}
        </Button>
      )}
    </div>
  );
}
