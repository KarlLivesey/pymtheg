// SPDX-License-Identifier: MIT
// From a place in the code to the same place in someone's own editor.
import { createContext, useContext, useSyncExternalStore } from "react";
import { editorHref } from "../../src/shared/editor-address";
import { absolutePath } from "./app-helpers";
import { savedPreference, sendPreference } from "./preferences";

/** The project's folder, and the way to where the address is set. */
export const EditorPlace = createContext<{
  root: string | undefined;
  onSettings: () => void;
} | null>(null);

const readers = new Set<() => void>();
const follow = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};
const saved = () => savedPreference("editor") ?? "";
export const useEditorAddress = () => useSyncExternalStore(follow, saved);
/** The one that is on its way to be kept, the last of several. */
let sent: { address: string } | undefined;
/** What was asked for last, whether it is kept by now or not yet. */
export const lastEditorAddress = () => sent?.address ?? saved();
/** Holds once Studio has kept it. */
export async function keepEditorAddress(address: string) {
  const mine = (sent = { address });
  try {
    await sendPreference("editor", address);
    document.documentElement.dataset.editor = address;
    for (const reader of readers) reader();
  } finally {
    if (sent === mine) sent = undefined;
  }
}

/** The link that opens a line of a file at such an address. */
export function editorLink(
  address: string,
  root: string,
  file: string,
  line = 1,
) {
  const href = editorHref(address, absolutePath(root, file), line);
  return {
    href,
    // One over HTTP is a page: it does not take the place of this one.
    ...(/^https?:/i.test(href)
      ? { target: "_blank", rel: "noopener noreferrer" }
      : {}),
  };
}

/** What opens a place in the editor: a link's address, or what a menu does. Where
 * none is set the menu leads to where that is done. */
export function useOwnEditor() {
  const address = useEditorAddress(),
    place = useContext(EditorPlace);
  const linkTo = (file: string, line?: number) =>
    address && place?.root ? editorLink(address, place.root, file, line) : null;
  return {
    linkTo,
    open: (file: string, line?: number) => {
      const link = linkTo(file, line);
      if (!link) return place?.onSettings();
      Object.assign(document.createElement("a"), link).click();
    },
  };
}

/** Only where an address is set. */
export function OpenInEditor({ file, line }: { file: string; line: number }) {
  const link = useOwnEditor().linkTo(file, line);
  return (
    link && (
      <a className="text-link" {...link}>
        Open in your editor
      </a>
    )
  );
}
