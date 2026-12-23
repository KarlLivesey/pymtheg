// SPDX-License-Identifier: MIT
// Seeded random Go edits.

import { dirname, join } from "node:path";

/**
 * The Go edit of one seeded run. `random` and `pick` are the run's PRNG,
 * `sourceOf` and `sourceByFile` its current sources; the edit keeps its own
 * declaration targets, created files and go.mod turn.
 */
export function goEditor({
  random,
  pick,
  moreGo,
  goModMeaning,
  nameDelta,
  signatureTargets,
  looseCalls,
  sourceOf,
  sourceByFile,
}: {
  random: () => number;
  pick: <T>(items: T[]) => T;
  moreGo: boolean;
  goModMeaning: boolean;
  nameDelta: boolean;
  signatureTargets: { file: string; name: string }[];
  /** Methods called somewhere on a value of no known type. */
  looseCalls: string[];
  sourceOf: (file: string) => string;
  sourceByFile: Map<string, string>;
}) {
  const goKinds = [
    "body",
    "comment",
    "export",
    "signature",
    "signature",
    "interface",
    "implemented",
    "implemented",
    "member",
    "member",
    "member-gone",
    "type-renamed",
    "called-type",
    "called-type",
    "contract",
    "contract",
    "embed",
    "embed",
    "import",
    "dot",
    "file-add",
    "file-delete",
    "build",
    ...(moreGo ? ["break", "break", "gomod", "gomod", "move", "move"] : []),
    // A renamed function gets its old name back: callers elsewhere that
    // went unresolved resolve again (a new name other files already call).
    ...(nameDelta ? ["restore", "restore", "restore", "method", "method"] : []),
  ];
  const renamed: { file: string; from: string; to: string }[] = [];
  const goTargets = new Map<string, string>();
  let gomodTurn = 0;
  const created: string[] = [];
  const contracts: { file: string; text: string; there: boolean }[] = [];
  const calledTypes: { file: string; type: string }[] = [];

  function goEdit(step: number, file: string, source: string) {
    const header = /^package ([\p{L}_][\p{L}\p{N}_]*)[^\S\n]*$/mu.exec(source);
    if (!header)
      return { file, kind: "comment", text: source + "\n// Random edit.\n" };
    const kind = pick(goKinds);
    const anchor = header.index + header[0].length;
    const insert = (at: number, text: string) =>
      source.slice(0, at) + text + source.slice(at);
    const suffix = file.endsWith("_test.go") ? "_test.go" : ".go";
    const added = join(dirname(file), `c27_random_${step}${suffix}`);
    const name = `C27Random${step}`;
    const declaration = goTargets.get(file);
    switch (kind) {
      case "body": {
        const functions = [...source.matchAll(/^func [^\n{}]*\)[^\n{}]*\{/gm)];
        if (functions.length) {
          const match = pick(functions);
          return {
            file,
            kind,
            text: insert(match.index + match[0].length, " _ = 0;"),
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
            `^(func\\s+)${targetName}(?=\\s*[\\[(])`,
            "mu",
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
      case "method": {
        // A method on one of the file's types: its method set changes.
        const types = [...source.matchAll(/^type (\w+) struct \{/gm)];
        if (types.length) {
          const type = pick(types)[1];
          return {
            file,
            kind,
            text: source + `\nfunc (*${type}) ${name}() int { return 1 }\n`,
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
          const header = new RegExp(
            `^(func\\s+)${back.from}(?=\\s*[\\[(])`,
            "mu",
          );
          if (header.test(text))
            return {
              file: back.file,
              kind,
              text: text.replace(header, `$1${back.to}`),
            };
        }
        break;
      }
      case "interface": {
        const interfaces = [...source.matchAll(/^type \w+ interface \{/gm)];
        if (interfaces.length) {
          const match = pick(interfaces);
          return {
            file,
            kind,
            text: insert(match.index + match[0].length, `\n${name}()\n`),
          };
        }
        return {
          file,
          kind,
          text: source + `\ntype ${name} interface { String() string }\n`,
        };
      }
      // A type or interface that others may embed gains a member, loses one
      // or goes.
      case "member": {
        const types = [
          ...source.matchAll(/^type (\w+) (struct|interface) \{\n/gm),
        ];
        if (!types.length) break;
        const [line, type, what] = pick(types);
        const member = pick(["String() string", "Close() error", "Lock()"]);
        return {
          file,
          kind,
          text:
            what === "struct"
              ? `${source}\nfunc (*${type}) ${member} { panic(0) }\n`
              : source.replace(line, `${line}\t${member}\n`),
        };
      }
      case "member-gone": {
        const members = [
          ...source.matchAll(/^\t[A-Z]\w*(\(.*\).*| \*?[\w.]+)\n/gm),
          ...source.matchAll(/^func \(\w+ \*?\w+\) \w+\(.*\).*\{ .* \}\n/gm),
        ];
        if (!members.length) break;
        const { 0: line, index } = pick(members);
        return {
          file,
          kind,
          text: source.slice(0, index) + source.slice(index + line.length),
        };
      }
      case "type-renamed": {
        const types = [...source.matchAll(/^type \w+ /gm)];
        if (!types.length) break;
        const { 0: line, index } = pick(types);
        return { file, kind, text: insert(index + line.length - 1, name) };
      }
      // A type comes, or goes again, with a method that is called on a value
      // of no known type: such a call lists every method of its name.
      case "called-type": {
        const last = random() < 0.5 ? calledTypes.pop() : undefined;
        if (last) {
          // Another edit may have changed its method's body since.
          const from = sourceOf(last.file);
          const { type } = last;
          const text = from.replace(
            new RegExp(
              `\\ntype ${type} struct\\{\\}\\n\\nfunc \\(${type}\\) .*\\n`,
            ),
            "",
          );
          if (text === from) break;
          return { file: last.file, kind: "called-type-gone", text };
        }
        if (!looseCalls.length) break;
        const text = `\ntype ${name} struct{}\n\nfunc (${name}) ${pick(looseCalls)}() {}\n`;
        calledTypes.push({ file, type: name });
        return { file, kind, text: source + text };
      }
      // A package of one interface that nothing names comes, goes with its
      // only file, and comes back: only its implementers know of it.
      case "contract": {
        const known = random() < 0.7 && contracts.length && pick(contracts);
        if (known) {
          known.there = !known.there;
          return known.there
            ? { file: known.file, kind: "contract-back", text: known.text }
            : { file: known.file, kind: "contract-gone" };
        }
        const method = pick([
          "String() string",
          "Error() string",
          "Close() error",
        ]);
        const contract = {
          file: `c27contract${step}/contract.go`,
          text: `package c27contract${step}\n\ntype Contract interface{ ${method} }\n`,
          there: true,
        };
        contracts.push(contract);
        return { file: contract.file, kind, text: contract.text };
      }
      // An interface that types anywhere may implement, by methods of their
      // own or by ones that come to them from an embedded type or a library.
      case "implemented":
        return {
          file,
          kind,
          text:
            source +
            `\ntype ${name} interface { ${pick([
              "String() string",
              "Error() string",
              "Close() error",
              "Read(p []byte) (n int, err error)",
              "Write(p []byte) (n int, err error)",
              "Lock(); Unlock()",
            ])} }\n`,
        };
      case "embed":
        return {
          file,
          kind,
          text:
            source +
            `\ntype ${name}Inner struct{}\nfunc (${name}Inner) String() string { return "" }\ntype ${name} struct{ ${name}Inner }\n`,
        };
      case "import":
      case "dot":
        return {
          file,
          kind,
          text: insert(
            anchor,
            `\n\nimport ${kind === "dot" ? "." : "_"} "${pick(["io", "context", "bytes", "strings"])}"\n`,
          ),
        };
      case "file-add":
        created.push(added);
        return {
          file: added,
          kind,
          text: `package ${header[1]}\n\nfunc ${name}() int { return 1 }\n`,
        };
      case "file-delete": {
        if (created.length) {
          const index = Math.floor(random() * created.length);
          return { file: created.splice(index, 1)[0]!, kind };
        }
        created.push(added);
        return {
          file: added,
          kind: "file-add",
          text: `package ${header[1]}\n\nfunc ${name}() int { return 1 }\n`,
        };
      }
      case "break":
        // A parse break: an unterminated declaration after the package line.
        return { file, kind, text: insert(anchor, "\n\nfunc c55Broken( {\n") };
      case "gomod": {
        const text = sourceOf("go.mod");
        if (goModMeaning) {
          gomodTurn++;
          if (gomodTurn % 2 === 1) {
            const module = /^module\s+(\S+)\s*$/m.exec(text);
            if (module) {
              const path = module[1]!.endsWith("/c55renamed")
                ? module[1]!.slice(0, -"/c55renamed".length)
                : `${module[1]}/c55renamed`;
              return {
                file: "go.mod",
                kind: "gomod-module",
                text: text.replace(module[0], `module ${path}`),
              };
            }
          }
          const require =
            /^(require\s+|\t)(\S+)\s+(v\S+?)(-c55)?(\s*(?:\/\/.*)?)$/m.exec(
              text,
            );
          if (require) {
            const [line, lead, path, version, marked, rest] = require;
            return {
              file: "go.mod",
              kind: "gomod-require",
              text: text.replace(
                line,
                `${lead}${path} ${version}${marked ? "" : "-c55"}${rest}`,
              ),
            };
          }
        }
        return {
          file: "go.mod",
          kind,
          text: text + `\n// c55 go.mod edit ${step}\n`,
        };
      }
      case "move": {
        const moved = join(dirname(file), `c55_moved_${step}${suffix}`);
        sourceByFile.set(moved, source);
        return { file, kind, text: undefined, also: moved };
      }
      case "build":
        return {
          file,
          kind,
          text: /^\/\/go:build .+$/m.test(source)
            ? source.replace(/^\/\/go:build .+$/m, `//go:build c27_tag_${step}`)
            : `//go:build c27_tag_${step}\n\n${source}`,
        };
      case "export": {
        if (declaration && source.includes(declaration)) {
          goTargets.delete(file);
          return {
            file,
            kind: "remove-export",
            text: source.replace(declaration, ""),
          };
        }
        const added = `\nfunc ${name}() int { return 1 }\n`;
        goTargets.set(file, added);
        return { file, kind: "add-export", text: source + added };
      }
    }
    return { file, kind: "comment", text: source + "\n// Random edit.\n" };
  }
  return goEdit;
}
