// SPDX-License-Identifier: MIT
// macOS and Windows see `Since.tsx` and `since.ts` as one name to import
// ("./Since" finds the other), and one path written in two cases as one file.
import { execFileSync } from "node:child_process";

const seen = new Map();
const alike = [];
for (const path of execFileSync("git", ["ls-files", "-z"], {
  encoding: "utf8",
}).split("\0")) {
  // Names that an import gives without their ending are one kind.
  const name = path.replace(/(?<!\.d)\.[cm]?[jt]sx?$/, ".js");
  const known = seen.get(name.toLowerCase());
  if (known === undefined) seen.set(name.toLowerCase(), { name, path });
  else if (known.name !== name) alike.push(`${known.path} and ${path}`);
}
if (alike.length) {
  console.error(
    `These differ only in upper and lower case, which macOS and Windows do not tell apart:\n${alike.join("\n")}`,
  );
  process.exitCode = 1;
}
