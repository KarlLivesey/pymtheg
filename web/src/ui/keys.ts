// SPDX-License-Identifier: MIT
/** How this machine names a key pressed with Ctrl, or ⌘ on an Apple one. */
export const withMod = (key: string) =>
  `${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"} ${key}`;
