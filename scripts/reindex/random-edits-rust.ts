// SPDX-License-Identifier: MIT
// Seeded random Rust edits.

import { dirname, join } from "node:path";

// C-36: Rust edits weighted to what other files read: signatures, imports,
// macros, module structure, attributes and file membership.
const rustKinds = [
  "body",
  "comment",
  "export",
  "signature",
  "signature",
  "import",
  "import",
  "macro",
  "macro",
  "mod-add",
  "mod-add",
  "file-delete",
  "cfg",
  "derive",
];
const rustScopedKinds = [
  ...Array<string>(6).fill("body"),
  ...Array<string>(6).fill("call"),
  ...Array<string>(4).fill("comment"),
  // Each other kind once.
  ...new Set(rustKinds.filter((kind) => !["body", "comment"].includes(kind))),
];
/**
 * The Rust edit of one seeded run. `random` and `pick` are the run's PRNG,
 * `sourceOf` and `sourceByFile` its current sources; the edit keeps its own
 * created files.
 */
export function rustEditor({
  random,
  pick,
  scopedMix,
  nameDelta,
  signatureTargets,
  sourceOf,
  sourceByFile,
}: {
  random: () => number;
  pick: <T>(items: T[]) => T;
  scopedMix: boolean;
  nameDelta: boolean;
  signatureTargets: { file: string; name: string }[];
  sourceOf: (file: string) => string;
  sourceByFile: Map<string, string>;
}) {
  const rustCreated: { added: string; parent: string }[] = [];
  // Name delta: renamed functions get their old names back, methods are
  // added to impl blocks, and added functions are removed again.
  const renamed: { file: string; from: string; to: string }[] = [];
  const exported: { file: string; added: string }[] = [];
  const nameKinds = nameDelta
    ? ["restore", "restore", "restore", "method", "method", "unexport"]
    : [];
  function rustEdit(step: number, file: string, source: string) {
    const kind = pick([
      ...(scopedMix ? rustScopedKinds : rustKinds),
      ...nameKinds,
    ]);
    const insert = (at: number, text: string) =>
      source.slice(0, at) + text + source.slice(at);
    // After any inner attributes, doc comments and blank lines at the top.
    const head = /^(?:\s*(?:#!\[[^\n]*\]|\/\/[^\n]*)\n)*/.exec(source)![0]
      .length;
    const name = `c36_random_${step}`;
    switch (kind) {
      case "body": {
        const functions = [
          ...source.matchAll(/^\s*(?:pub[^\n]*?)?fn [^\n;]*\{$/gm),
        ];
        if (functions.length) {
          const match = pick(functions);
          return {
            file,
            kind,
            text: insert(match.index + match[0].length, "\n    let _ = 0;"),
          };
        }
        break;
      }
      case "call": {
        // A statement that adds call links in an existing function body.
        const functions = [
          ...source.matchAll(/^\s*(?:pub[^\n]*?)?fn [^\n;]*\{$/gm),
        ];
        if (functions.length) {
          const match = pick(functions);
          return {
            file,
            kind,
            text: insert(
              match.index + match[0].length,
              "\n    let _ = std::mem::size_of::<u8>();",
            ),
          };
        }
        break;
      }
      case "export": {
        const added = `\npub fn ${name}() -> u32 {\n    1\n}\n`;
        if (nameDelta) exported.push({ file, added });
        return { file, kind, text: source + added };
      }
      case "unexport": {
        while (exported.length) {
          const back = exported.splice(
            Math.floor(random() * exported.length),
            1,
          )[0]!;
          const text = sourceOf(back.file);
          if (text.includes(back.added))
            return {
              file: back.file,
              kind,
              text: text.replace(back.added, ""),
            };
        }
        break;
      }
      case "method": {
        const impls = [...source.matchAll(/^impl[^\n;]*\{$/gm)];
        if (impls.length) {
          const match = pick(impls);
          return {
            file,
            kind,
            text: insert(
              match.index + match[0].length,
              `\n    pub fn ${name}(&self) -> u32 {\n        1\n    }`,
            ),
          };
        }
        break;
      }
      case "restore": {
        while (renamed.length) {
          const back = renamed.splice(
            Math.floor(random() * renamed.length),
            1,
          )[0]!;
          const text = sourceOf(back.file);
          const header = new RegExp(`(\\bfn\\s+)${back.from}(?=\\s*[<(])`, "u");
          if (header.test(text))
            return {
              file: back.file,
              kind,
              text: text.replace(header, `$1${back.to}`),
            };
        }
        break;
      }
      case "signature": {
        const start = Math.floor(random() * signatureTargets.length);
        for (const { file: targetFile, name: targetName } of [
          ...signatureTargets.slice(start),
          ...signatureTargets.slice(0, start),
        ]) {
          const text = sourceOf(targetFile);
          const header = new RegExp(
            `(\\bfn\\s+)${targetName}(?=\\s*[<(])`,
            "u",
          );
          if (header.test(text)) {
            renamed.push({ file: targetFile, from: name, to: targetName });
            return {
              file: targetFile,
              kind,
              text: text.replace(header, `$1${name}`),
            };
          }
        }
        break;
      }
      case "import": {
        const uses = [...source.matchAll(/^use [^\n]*;\n/gm)];
        if (uses.length && random() < 0.5) {
          const match = pick(uses);
          return {
            file,
            kind: "remove-import",
            text:
              source.slice(0, match.index) +
              source.slice(match.index + match[0].length),
          };
        }
        return {
          file,
          kind: "add-import",
          text: insert(
            head,
            `use std::${pick(["collections::*", "fmt::Write as _", "io::{self, Read}", "sync::Arc"])};\n`,
          ),
        };
      }
      case "macro": {
        const macros = [...source.matchAll(/macro_rules!\s*\w+\s*\{/g)];
        if (macros.length && random() < 0.5) {
          const match = pick(macros);
          return {
            file,
            kind: "change-macro",
            text: insert(
              match.index + match[0].length,
              `\n    (${name}) => {};`,
            ),
          };
        }
        return {
          file,
          kind: "add-macro",
          text: insert(head, `macro_rules! ${name} {\n    () => {};\n}\n`),
        };
      }
      case "mod-add": {
        // A module file's children sit beside mod.rs, lib.rs and main.rs, and
        // in a directory named after any other file.
        const owner = file.split("/").pop();
        const added = ["mod.rs", "lib.rs", "main.rs"].includes(owner!)
          ? join(dirname(file), `${name}.rs`)
          : join(dirname(file), owner!.slice(0, -3), `${name}.rs`);
        rustCreated.push({ added, parent: file });
        sourceByFile.set(added, `pub fn ${name}() -> u32 {\n    1\n}\n`);
        return {
          file,
          kind,
          text: insert(head, `pub mod ${name};\n`),
          also: added,
        };
      }
      case "file-delete":
        if (rustCreated.length) {
          const { added } = rustCreated.splice(
            Math.floor(random() * rustCreated.length),
            1,
          )[0]!;
          return { file: added, kind };
        }
        break;
      case "cfg":
      case "derive": {
        const items = [
          ...source.matchAll(
            kind === "cfg"
              ? /^(?:pub(?:\([^)]*\))? )?(?:fn|struct|enum|mod|const|static|trait|type) /gm
              : /^(?:pub(?:\([^)]*\))? )?(?:struct|enum) /gm,
          ),
        ];
        if (items.length) {
          const match = pick(items);
          return {
            file,
            kind,
            text: insert(
              match.index,
              kind === "cfg"
                ? `#[cfg(feature = "${name}")]\n`
                : "#[derive(Debug)]\n",
            ),
          };
        }
        break;
      }
    }
    return { file, kind: "comment", text: source + "\n// c36 random edit\n" };
  }
  return rustEdit;
}
