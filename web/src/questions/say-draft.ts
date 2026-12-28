// SPDX-License-Identifier: MIT
// What is being said and is not sent yet: one, the same in every panel.
import { draftsIn, type Written } from "../drafts";
import type { AskedAbout } from "./asked-about";

export interface SayDraft extends Written {
  /** Where one was when it was begun. */
  about: AskedAbout | null;
}
/** The one there is. */
export const said = "feedback";
export const sayDrafts = draftsIn<SayDraft>("said");
sayDrafts.takeOver("say", said, (draft) => draft as SayDraft);
