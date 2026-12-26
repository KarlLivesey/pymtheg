// SPDX-License-Identifier: MIT
/** An Apple machine has ⌘ where others have Ctrl. */
export const isApple = /Mac|iPhone|iPad/.test(navigator.platform);
/** How this machine names a key pressed with Ctrl or ⌘. */
export const withMod = (key: string) => `${isApple ? "⌘" : "Ctrl"} ${key}`;
