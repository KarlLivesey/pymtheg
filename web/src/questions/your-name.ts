// SPDX-License-Identifier: MIT
// The name of whoever is here, asked for where Git has none.
const nameKey = "pymtheg-your-name";

export function yourName() {
  try {
    return localStorage.getItem(nameKey) ?? "";
  } catch {
    return "";
  }
}
export function keepYourName(name: string) {
  try {
    localStorage.setItem(nameKey, name);
  } catch {
    // Storage refused: it is asked for again.
  }
}
