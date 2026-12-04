// SPDX-License-Identifier: MIT
// C-112 parser controls for attributes on tuple elements. Runs the shipped
// parseRust from a copied build root (<root>/dist and <root>/grammars, the
// grammar being whichever .wasm that root holds) over the fixed Bevy crate
// root and small controls, and prints one JSON record per case.
//   node tuple-controls.mjs <buildRoot> <bevy_render/src/lib.rs>
//   node tuple-controls.mjs compare <stock.json> <candidate.json>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export const controls = {
  // Same shape as the rustc control and Bevy line 421: a later element.
  enabledShape: `fn on() -> u8 { 2 }
fn main() {
    let plugin_set = (1u8, #[cfg(feature = "control")] on(),);
}
`,
  // The complementary condition on the same element.
  disabledShape: `fn on() -> u8 { 2 }
fn off() -> u8 { 3 }
fn main() {
    let plugin_set = (1u8, #[cfg(not(feature = "control"))] off(), on());
}
`,
  multipleAttributes: `fn on() -> u8 { 2 }
fn main() {
    let plugin_set = (1u8, #[cfg(feature = "control")] #[cfg(feature = "second")] on());
}
`,
  firstElement: `fn on() -> u8 { 2 }
fn main() {
    let plugin_set = (#[cfg(feature = "control")] on(), 1u8);
}
`,
  ordinaryTuple: `fn on() -> u8 { 2 }
fn off() -> u8 { 3 }
fn main() {
    let plugin_set = (1u8, on(), off());
}
`,
  malformedAttributeOnly: `fn main() {
    let plugin_set = (1u8, #[cfg(feature = "control")]);
}
`,
  malformedAttributeComma: `fn main() {
    let plugin_set = (1u8, #[cfg(feature = "control")], 2u8);
}
`,
  malformedNoComma: `fn on() -> u8 { 2 }
fn main() {
    let plugin_set = (1u8 #[cfg(feature = "control")] on());
}
`,
  malformedInnerAttribute: `fn on() -> u8 { 2 }
fn main() {
    let plugin_set = (1u8, #![cfg(feature = "control")] on());
}
`,
};

function summarize(name, text, result) {
  const calls = result.links
    .filter((l) => ["on", "off"].includes(l.targetName))
    .map((l) => ({
      targetName: l.targetName,
      kind: l.kind,
      conditions: l.data?.conditions ?? null,
    }));
  return {
    name,
    sourceSha256: sha256(text),
    status: result.status,
    diagnostics: result.diagnostics.map((d) => d.message),
    symbolCount: result.symbols.length,
    linkCount: result.links.length,
    diagnosticModule: result.symbols.some(
      (s) => s.name === "diagnostic" && /mod/i.test(s.kind),
    ),
    calls,
    resultSha256: sha256(JSON.stringify(result)),
  };
}

if (process.argv[2] === "compare") {
  const [a, b] = process.argv
    .slice(3)
    .map(
      (p) =>
        new Map(
          JSON.parse(readFileSync(p, "utf8")).cases.map((c) => [c.name, c]),
        ),
    );
  const rows = [...a.keys()].map((name) => {
    const x = a.get(name);
    const y = b.get(name);
    return {
      name,
      identicalResult: x.resultSha256 === y.resultSha256,
      stock: { status: x.status, symbols: x.symbolCount, links: x.linkCount },
      candidate: {
        status: y.status,
        symbols: y.symbolCount,
        links: y.linkCount,
      },
    };
  });
  console.log(JSON.stringify(rows, null, 2));
} else {
  const [root, bevy] = process.argv.slice(2).map((p) => resolve(p));
  const wasm = join(root, "grammars/rust/tree-sitter-rust.wasm");
  const { parseRust } = await import(
    pathToFileURL(join(root, "dist/graph/languages/rust/parse.js")).href
  );
  // AST attachment: every attribute_item directly inside a tuple_expression,
  // with the named sibling it precedes, read with the same .wasm.
  const require = createRequire(join(root, "package.json"));
  const { Parser, Language } = await import(
    pathToFileURL(require.resolve("web-tree-sitter")).href
  );
  await Parser.init({
    locateFile: () => require.resolve("web-tree-sitter/web-tree-sitter.wasm"),
  });
  const parser = new Parser();
  parser.setLanguage(await Language.load(wasm));
  const attachments = (text) => {
    const tree = parser.parse(text);
    const out = [];
    const walk = (n) => {
      if (
        n.type === "attribute_item" &&
        n.parent?.type === "tuple_expression"
      ) {
        let next = n.nextNamedSibling;
        while (next?.type === "attribute_item") next = next.nextNamedSibling;
        out.push({
          line: n.startPosition.row + 1,
          attribute: n.text,
          element: next ? `${next.type}: ${next.text.slice(0, 40)}` : null,
        });
      }
      for (const c of n.children) walk(c);
    };
    walk(tree.rootNode);
    const hasError = tree.rootNode.hasError;
    tree.delete();
    return { hasError, tupleAttributes: out };
  };
  const cases = [];
  const bevyText = readFileSync(bevy, "utf8");
  const bevyResult = await parseRust({
    path: "crates/bevy_render/src/lib.rs",
    text: bevyText,
  });
  const bevyCase = summarize("bevyRenderRoot", bevyText, bevyResult);
  // Links that start on the conditioned element's lines (420-423).
  const lineOf = (offset) => bevyText.slice(0, offset).split("\n").length;
  bevyCase.element = bevyResult.links
    .filter((l) => {
      const line = lineOf(l.range.start);
      return line >= 420 && line <= 423;
    })
    .map((l) => ({
      line: lineOf(l.range.start),
      targetName: l.targetName,
      kind: l.kind,
      conditions: l.data?.conditions ?? null,
    }));
  bevyCase.ast = attachments(bevyText);
  cases.push(bevyCase);
  for (const [name, text] of Object.entries(controls))
    cases.push({
      ...summarize(name, text, await parseRust({ path: "src/main.rs", text })),
      ast: attachments(text),
    });
  console.log(
    JSON.stringify(
      { grammarSha256: sha256(readFileSync(wasm)), cases },
      null,
      2,
    ),
  );
}
