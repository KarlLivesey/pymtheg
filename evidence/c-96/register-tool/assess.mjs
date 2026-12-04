// SPDX-License-Identifier: MIT
// Add a read-only proof assessment after C-96's trace in a copied resolver.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/resolve.js"));
let source = readFileSync(file, "utf8");
const anchor =
  '            loc.file === c96Site && raw === "ResolutionObserver" && ns === "type";';
assert.equal(source.split(anchor).length, 2);
source = source.replace(
  anchor,
  `${anchor}
        if (c96Active) {
            const root = "pnpm/crates/package-manager/src/lib.rs";
            const places = ownerPlace(root, "");
            const packageRoot = roots.get(root);
            const rootFile = ctx.files.find(f => f.path === root);
            const rootUses = importsByScope.get(root + "|");
            const addGlob = rootUses?.globs.some(link => link.targetName === "add::*");
            const addSymbol = (table.get(key(root, "add")) ?? []).find(s => s.kind === "module");
            const addPlaces = addSymbol ? modulePlaces.get(addSymbol.id) ?? [] : [];
            const addFile = addPlaces[0]?.file;
            const add = ctx.files.find(f => f.path === addFile);
            const originKey = root + "|add";
            const attributes = (data(add?.result ?? {}).opaqueAttributes ?? []).filter(
                a => a.name === "derive" && a.scope === "" && a.raw.includes("Diagnostic")
            );
            const opaqueDerive = (opaqueOrigins.get(originKey) ?? []).find(
                origin => origin.attribute && origin.name === "derive" &&
                    origin.loc.file === addFile &&
                    attributes.some(attribute => attribute.start === origin.start)
            );
            const registration = (data(rootFile?.result ?? {}).opaqueAttributes ?? []).find(
                a => a.name === "register_tool" && a.raw === "#[register_tool(perfectionist)]"
            );
            if (!registration || !packageRoot || !addGlob || !opaqueDerive ||
                !opaqueScopes.has(originKey))
                throw Error("C-96 registration obstruction did not reconcile");
            console.error(JSON.stringify({
                probe: "c96-register-binding-proof",
                decision: "withhold",
                root,
                capturedCrateRoot: packageRoot.crate.root,
                rootPlacements: places.map(p => ({ crate: p.crate.root, scope: p.scope, uncertain: !!p.uncertain })),
                edition: packageRoot.crate.edition,
                registration: { raw: registration.raw, conditions: registration.conditions },
                sameNameExplicitAliases: [...importsByScope.values()].reduce(
                    (n, entry) => n + (entry.explicit.get("register_tool")?.length ?? 0), 0
                ),
                capturedMacroInventory: c90Names.get("register_tool") ?? {},
                visibleRootGlobs: rootUses.globs.length,
                blocker: {
                    reexport: "add::*", file: addFile, sourceStatus: add.result.status,
                    attribute: attributes.find(attribute => attribute.start === opaqueDerive.start).raw,
                    attributeScope: opaqueDerive.loc.scope, conditional: opaqueDerive.conditions ?? [],
                    originStillOpaque: opaqueScopes.has(originKey),
                }
            }));
        }`,
);
writeFileSync(file, source);
