// SPDX-License-Identifier: MIT
// Scratch-only candidate. Apply to fc86a74e with the pinned development compiler.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [product] = process.argv.slice(2);
const revision = "48a229ceaefd4985c50990b14116b6d856af0985";
assert.ok(
  execFileSync("rustc", ["-vV"], { encoding: "utf8" })
    .split("\n")
    .includes("commit-hash: " + revision),
);
const directory = join(product, "src/graph/languages/rust");
function edit(file, change) {
  const path = join(directory, file);
  let source = readFileSync(path, "utf8");
  change((anchor, replacement) => {
    assert.equal(source.split(anchor).length, 2, anchor);
    source = source.replace(anchor, () => replacement);
  });
  writeFileSync(path, source);
}

edit("parse.ts", (replace) => {
  const anchor =
    "export async function parseRust(source: SourceInput): Promise<ParseResult> {";
  replace(
    anchor,
    `export const c96CompilerRevision = "${revision}";
const c96PairedRegistration = '#![cfg_attr(dylint_lib = "perfectionist", feature(register_tool))]\\n' +
  '#![cfg_attr(dylint_lib = "perfectionist", register_tool(perfectionist))]';

function markC96Registration(source: SourceInput, result: ParseResult): void {
  if (result.status !== "clean" || !result.data) return;
  const pair = source.text.indexOf(c96PairedRegistration);
  if (pair < 0 || (pair !== 0 && source.text[pair - 1] !== "\\n") ||
      !["\\n", undefined].includes(source.text[pair + c96PairedRegistration.length]) ||
      source.text.match(/\\bregister_tool\\b/g)?.length !== 2) return;
  const start = pair + c96PairedRegistration.lastIndexOf("register_tool(");
  const metadata = result.data as Record<string, Json>;
  const origins = metadata.opaqueAttributes as Record<string, Json>[];
  const root = result.symbols.find(s => s.key === "file");
  if (!(root?.data as Record<string, Json> | undefined)?.opaqueItemAttributes ||
      !((root!.data as Record<string, Json>).opaqueItemAttributes as string[]).includes("register_tool"))
    return;
  const attributes = origins.filter(a => a.start === start);
  const a = attributes[0];
  if (attributes.length === 1 && a?.name === "register_tool" &&
      a.raw === "#[register_tool(perfectionist)]" && a.scope === "" && a.module === "" &&
      JSON.stringify(a.conditions) === JSON.stringify(['dylint_lib="perfectionist"']))
    metadata.c96PairedOrigin = { start, compiler: c96CompilerRevision };
}

${anchor}`,
  );
  const save =
    "    return result;\n  } catch (error) {\n    throw new Error(\n      `Rust parser internal error:";
  replace(save, "    markC96Registration(source, result);\n" + save);
});

edit("resolve.ts", (replace) => {
  replace(
    '  type MacroUseImport,\n} from "./parse.js";',
    '  type MacroUseImport,\n  c96CompilerRevision,\n} from "./parse.js";',
  );
  const itemCache = "  const itemPresenceCache = new Map<string, string[]>();";
  replace(
    itemCache,
    `  const c96Roots = new Map<string, number>();
  function writtenOpacity(item?: GraphSymbol | GraphLink): string[] {
    const names = (data(item ?? {}).opaqueItemAttributes ?? []) as string[];
    return item && c96Roots.has(item.file) && names.includes("register_tool")
      ? names.filter(name => name !== "register_tool")
      : names;
  }
${itemCache}`,
  );
  replace(
    "          ...((data(item).opaqueItemAttributes ?? []) as string[]),",
    "          ...writtenOpacity(item),",
  );
  const placement = "  const ownerCache = new Map<string, Place[]>();";
  replace(
    placement,
    `  {
    const names = new Set(["register_tool", "feature", "cfg_attr"]);
    for (const file of ctx.files) {
      const marker = data(file.result).c96PairedOrigin as
        { compiler: string; start: number } | undefined;
      if (file.result.status !== "clean" || marker?.compiler !== c96CompilerRevision) continue;
      const places = placesByScope.get(file.path + "|") ?? [];
      const place = places[0];
      if (places.length !== 1 || !place || place.crate.root !== file.path ||
          place.parent !== null || place.uncertain || place.crate.edition !== "2024" ||
          !["lib", "bin"].includes(place.crate.kind) || !place.symbol) continue;
      const bindings = attributeBindings.get(file.path + "|");
      if (bindings?.macroUse ||
          bindings?.macroUseImports?.some(entry => !entry.names || entry.names.some(name => names.has(name))))
        continue;
      c96Roots.set(file.path, marker.start);
    }
    if (c96Roots.size) {
      for (const link of ctx.links)
        if (c96Roots.has(link.file) && link.kind === "imports" && !str(data(link).scope) &&
            names.has(str(data(link).alias))) c96Roots.delete(link.file);
      // Rebuild the inherited list from the same placements, removing just
      // the verified root contribution. A descendant's own opacity still applies.
      for (const place of places)
        if (c96Roots.has(place.crate.root)) {
          const symbol = place.symbol;
          place.opaqueAttributes = [
            ...(place.parent?.opaqueAttributes ?? []),
            ...writtenOpacity(symbol),
            ...(place.parent && !data(symbol ?? {}).inline ? writtenOpacity(units.get(place.file)) : []),
          ];
        }
    }
  }
${placement}`,
  );
  replace(
    "        if (e.helper) deferredHelpers.push({ ...e, file: f.path });",
    "        if (e.start !== undefined && c96Roots.get(f.path) === e.start) continue;\n" +
      "        else if (e.helper) deferredHelpers.push({ ...e, file: f.path });",
  );
  const helper = "  const assumeUnseenHelperBindings = true;";
  replace(
    helper,
    helper +
      `
  let c95Providers: ReadonlySet<string> | undefined;
  let c95Phase = false;`,
  );
  replace(
    '                found = find(origin.name, loc, scope, "macro");',
    `                const spelling = origin.name;
                const absent = c95Phase && c95Providers &&
                  assumeUnseenHelperBindings && !mode && !scopeAudit &&
                  !libraryAudit && !macroIdentityFlavor && !macroIdentityProbe &&
                  !activeLookup && !activeMacroImports.length && !importExpansions.size &&
                  /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(spelling) &&
                  !["_", "self", "super", "crate"].includes(spelling) && !c95Providers.has(spelling);
                found = absent ? { symbols: [], complete: true } : find(spelling, loc, scope, "macro");`,
  );
  replace(
    "  standardImportProviders = undefined;",
    "  c95Providers = standardImportProviders;\n  standardImportProviders = undefined;",
  );
  replace(
    "  for (const origin of deferredHelpers)",
    "  c95Phase = true;\n  for (const origin of deferredHelpers)",
  );
  const end = "  itemPresenceCache.clear();\n  helperCache.clear();";
  replace(end, "  c95Phase = false;\n" + end);
  const afterExports = "  capturedHelperExports = captureExports(true);";
  replace(afterExports, afterExports + "\n  c95Phase = true;");
  const afterPresence = "  const scopedMembers = (s: GraphSymbol) =>";
  replace(
    afterPresence,
    "  c95Phase = false;\n  c95Providers = undefined;\n" + afterPresence,
  );
});
