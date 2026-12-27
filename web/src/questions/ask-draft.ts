// SPDX-License-Identifier: MIT
// A question that is written and not asked yet. It stays in this tab until it
// is: over a closed dialog, a failed save and a reload.
import type { AskedAbout } from "./asked-about";

const storeKey = "pymtheg-ask";

export interface AskDraft {
  title: string;
  situation: string;
  /** A name, or one of a kind. */
  target: string;
  choices: { title: string; means: string }[];
  waits: boolean;
  /** Where one was when it was begun. */
  about: AskedAbout | null;
}
const none: AskDraft = {
  title: "",
  situation: "",
  target: "agent",
  choices: [],
  waits: false,
  about: null,
};

export function askDraft(): AskDraft {
  try {
    return {
      ...none,
      ...(JSON.parse(sessionStorage.getItem(storeKey) ?? "{}") as object),
    };
  } catch {
    return none;
  }
}
export function keepAskDraft(draft: AskDraft | null) {
  try {
    if (draft) sessionStorage.setItem(storeKey, JSON.stringify(draft));
    else sessionStorage.removeItem(storeKey);
  } catch {
    // Storage refused: it is kept until the dialog closes.
  }
}
