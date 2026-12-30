// SPDX-License-Identifier: MIT
// The address that opens a file in someone's own editor. Which editor that is
// they say themselves, by its address: Studio knows none, and starts none.

export const longestEditorAddress = 300;
/** Addresses that a page would run or show as its own. */
const ofThePage = /^(javascript|vbscript|data|blob|about|file):/i;

/** What is wrong with an address, for who writes it; null where nothing is. */
export function editorTrouble(address: string): string | null {
  if (address.length > longestEditorAddress)
    return "That is too long for an address.";
  if (/[\s"'<>`\\]/.test(address) || /\p{Cc}/u.test(address))
    return "An address has no spaces and no quotes.";
  if (!/^[a-z][a-z0-9+.-]*:/i.test(address))
    return "Begin with what your editor is called by in an address, as in editor://.";
  if (ofThePage.test(address)) return "Such an address opens no editor.";
  if (!address.includes("{file}"))
    return "Say with {file} where the path of the file goes.";
  return null;
}

/** A whole path as an address has it: one with a drive as `/C:/shop/a.ts`. */
function pathInAddress(file: string) {
  const [, drive = "", rest = file] = /^([a-z]:)([\\/].*)$/is.exec(file) ?? [];
  const names = drive ? rest.split(/[\\/]/) : rest.split("/");
  return (drive && `/${drive}`) + names.map(encodeURIComponent).join("/");
}

/** The address of a line of a file, whose path is whole. */
export const editorHref = (address: string, file: string, line: number) =>
  address
    .replaceAll("{line}", String(line))
    .replaceAll("{file}", () => pathInAddress(file));
