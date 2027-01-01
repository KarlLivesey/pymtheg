// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { documentLink } from "../dist/studio/document-links.js";

// ---- document-reader
test("retained Markdown reads as structured text without active HTML or image requests", async () => {
  const temp = await mkdtemp(join(tmpdir(), "pym-reader-test-"));
  try {
    const require = createRequire(import.meta.url);
    const outfile = join(temp, "reader.mjs");
    await build({
      entryPoints: [resolve("web/src/DocumentReader.tsx")],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      jsx: "automatic",
      plugins: [
        {
          name: "one-react",
          setup(builder) {
            builder.onResolve({ filter: /^react(?:\/|$)/ }, (args) => ({
              path: require.resolve(args.path),
              external: true,
            }));
          },
        },
      ],
    });
    const { DocumentReader } = await import(pathToFileURL(outfile).href);
    const source =
      '# Storage plan\n\nKeep **durable** writes.\n\n- Flush first\n- Then acknowledge\n\n| Decision | Status |\n| --- | --- |\n| WAL | Accepted |\n\n```ts\nconst count = 2;\n```\n\n[Local](next.md) [Missing](missing.md) [External](https://example.test) [Unsafe](javascript:alert(1))\n\n![secret image](https://tracker.test/beacon.png)\n<script>alert("never")</script>\n';
    const html = renderToStaticMarkup(
      createElement(DocumentReader, {
        path: "docs/plan.md",
        text: source,
        paths: new Set(["docs/plan.md", "docs/next.md"]),
        isSource: false,
        onSource() {},
        onOpen() {},
      }),
    );
    assert.match(html, /<h2[^>]*>Storage plan<\/h2>/);
    assert.match(html, /<strong>durable<\/strong>/);
    assert.match(html, /<li>Flush first<\/li>/);
    assert.match(html, /<table>/);
    assert.match(html, /<code class="language-ts">/);
    assert.match(html, /docs\/missing.md is not kept here/);
    assert.match(html, /rel="noopener noreferrer"/);
    assert.doesNotMatch(
      html,
      /<script|<img|<iframe|href="javascript:|src="https:/i,
    );
    assert.match(html, /is not kept here/);
    assert.match(html, /&lt;script&gt;/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

// ---- document-links
test("reader links preserve the selected collection and never invent filesystem navigation", () => {
  const paths = new Set(["docs/intro.md", "design/choices.md", "docs/café.md"]);
  assert.deepEqual(
    documentLink("docs/intro.md", "../design/choices.md#durability", paths),
    { kind: "document", path: "design/choices.md", fragment: "durability" },
  );
  assert.deepEqual(documentLink("docs/intro.md", "#inputs", paths), {
    kind: "document",
    path: "docs/intro.md",
    fragment: "inputs",
  });
  assert.deepEqual(documentLink("docs/intro.md", "caf%C3%A9.md", paths), {
    kind: "document",
    path: "docs/café.md",
    fragment: "",
  });
  for (const href of [
    "../../secret.md",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,hi",
    "//tracker.test/x",
    "bad%",
    "absent.md",
    "..%2f..%2fetc/passwd",
    "../design\\choices.md",
  ])
    assert.equal(
      documentLink("docs/intro.md", href, paths).kind,
      "unavailable",
      href,
    );
  assert.deepEqual(
    documentLink("docs/intro.md", "https://example.test/design", paths),
    { kind: "external", href: "https://example.test/design" },
  );
});

test("a tab with little room keeps the words of a draft before its photos", async () => {
  const temp = await mkdtemp(join(tmpdir(), "pym-drafts-test-")),
    before = [globalThis.document, globalThis.sessionStorage];
  /** A tab that has room for so many letters. */
  const room = 400,
    refuses = (tab, name, value) =>
      Object.entries({ ...tab, [name]: value }).join().length > room;
  const tab = Object.defineProperties(
    {},
    {
      getItem: { value: (name) => tab[name] ?? null },
      removeItem: { value: (name) => void delete tab[name] },
      setItem: {
        value(name, value) {
          if (refuses(tab, name, value)) throw new Error("Full");
          tab[name] = value;
        },
      },
    },
  );
  Object.assign(globalThis, {
    document: { documentElement: { dataset: { project: "shop" } } },
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    value: tab,
    configurable: true,
    writable: true,
  });
  try {
    const outfile = join(temp, "drafts.mjs");
    await build({
      entryPoints: [resolve("web/src/drafts.ts")],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      alias: { react: createRequire(import.meta.url).resolve("react") },
    });
    /** The page anew: what it has then is what the tab kept. */
    const opened = async (count) =>
      (await import(`${pathToFileURL(outfile).href}?${count}`)).draftsIn(
        "said",
      );
    const photos = [{ url: "p".repeat(100), width: 1, height: 1, bytes: 75 }],
      drafts = await opened(1);
    drafts.keep("a", { words: "Short", photos });
    assert.equal(drafts.kept("a"), "all");
    const again = await opened(2);
    assert.deepEqual(again.now("a"), { words: "Short", photos });
    // What a release before kept under another name is found, once.
    tab["pymtheg-say shop"] = JSON.stringify({ words: "Before" });
    again.takeOver("say", "b", (draft) => draft);
    assert.equal(again.now("b").words, "Before");
    assert.equal(tab["pymtheg-say shop"], undefined);
    again.drop("b", again.now("b"));
    // The longer words fit only without the photo.
    const words = "w".repeat(250);
    drafts.keep("a", { words, photos });
    assert.equal(drafts.kept("a"), "words");
    assert.deepEqual((await opened(3)).now("a"), { words });
    drafts.keep("a", { words: "w".repeat(500), photos });
    assert.equal(drafts.kept("a"), "nothing");
  } finally {
    Object.assign(globalThis, {
      document: before[0],
      sessionStorage: before[1],
    });
    await rm(temp, { recursive: true, force: true });
  }
});

test("what leads on from a few uses counts those that the list shows, and is left out where there is no more", async () => {
  const temp = await mkdtemp(join(tmpdir(), "pym-words-test-"));
  try {
    const outfile = join(temp, "file-words.mjs");
    await build({
      entryPoints: [resolve("web/src/code/file-words.ts")],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
    });
    const { moreUses } = await import(pathToFileURL(outfile).href);
    const shown = (...counts) => counts.map((count) => ({ count }));
    for (const [uses, users, tests, says] of [
      [shown(1, 1, 1, 1, 1), 9, 2, "Show all 9"],
      [shown(1, 1, 1, 1, 1), 0, 6, "Show all 6"],
      [shown(1, 2), 2, 0, "Show the lines of code"],
      [shown(1), 1, 3, null],
      [shown(1), 0, 1, null],
    ])
      assert.equal(moreUses({ uses, users, tests }, true), says);
    assert.equal(
      moreUses({ uses: shown(1), users: 1, tests: 0 }, false),
      "Show the lines of code",
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("what changed in a record is told by what each field is, and what has no words is not told", async () => {
  const temp = await mkdtemp(join(tmpdir(), "pym-changed-test-"));
  try {
    const outfile = join(temp, "what-changed.mjs");
    await build({
      entryPoints: [resolve("web/src/plan/what-changed.ts")],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
    });
    const { whatChanged } = await import(pathToFileURL(outfile).href);
    const version = (id, data, edges = []) => ({
      entity: { id, name: data.title ?? id, document: "plan.json" },
      data,
      edges,
    });
    const record = (more) =>
      version("plan:R1", {
        id: "R1",
        kind: "requirement",
        title: "Keep it",
        owner: "unassigned",
        status: "proposed",
        detail: "",
        acceptance: "",
        evidence: "Seen",
        evidenceRevision: "one",
        links: [],
        ...more,
      });
    const says = (was, now) => {
      const { told, isMore } = whatChanged(was, now, () => "Same name");
      return [
        ...told.map(({ says }) => says),
        ...(isMore ? ["more"] : isMore === undefined ? ["perhaps"] : []),
      ];
    };
    assert.deepEqual(says(record({}), record({ evidenceRevision: "two" })), [
      "Its evidence is about another version of the plan now.",
    ]);
    // A field of somebody's own does not stand in the place of one of ours.
    assert.deepEqual(
      says(
        record({ state: "calm" }),
        record({ state: "calm", status: "accepted" }),
      ),
      ["Its state was “proposed” and is “accepted” now."],
    );
    assert.deepEqual(says(record({ state: "calm" }), record({ state: "x" })), [
      "Its state (its own field) was “calm” and is “x” now.",
    ]);
    assert.deepEqual(
      says(record({ parent: "plan:A" }), record({ parent: "plan:B" })),
      ["What it is part of was “Same name (A)” and is “Same name (B)” now."],
    );
    const needs = (target) =>
      record({ links: [{ kind: "depends-on", target }] });
    assert.deepEqual(
      says(needs("source:a.pym#pay"), needs("source:b.pym#pay")),
      [
        "It needs “Same name (a.pym)” no more.",
        "It needs “Same name (b.pym)” now.",
      ],
    );
    // Another record can be called otherwise in the other of the two: part of
    // the same it is all the same, and what it needs is named by each side.
    const inA = (target) =>
      record({ parent: "plan:A", links: [{ kind: "depends-on", target }] });
    assert.deepEqual(
      whatChanged(inA("plan:B"), inA("plan:C"), (target, side) =>
        [target, side].join(" "),
      ).told.map(({ says }) => says),
      ["It needs “plan:B was” no more.", "It needs “plan:C now” now."],
    );
    // What has no words is not hidden by what is told.
    assert.deepEqual(
      says(
        record({ x: [{ a: null }] }),
        record({ x: [{ a: null }, null], title: "Keep all" }),
      ),
      ["Its title was “Keep it” and is “Keep all” now.", "more"],
    );
    assert.deepEqual(says(record({ x: [] }), record({ x: [{ a: "b" }] })), [
      "Its x, 1, a was empty and is “b” now.",
    ]);
    // Words that were not there before are not said to be others now.
    assert.deepEqual(says(record({}), record({ acceptance: "It is seen" })), [
      "“Done when” said nothing. Now: “It is seen”.",
    ]);
    const why = (why) => record({ functionDesign: { why } });
    assert.deepEqual(says(why("Old"), why("New")), [
      "Why it exists was “Old” and is “New” now.",
    ]);
    assert.deepEqual(
      says(record({}), record({ evidence: "", evidenceRevision: "" })),
      ["Its evidence was “Seen” and is empty now."],
    );
    // Of what an imported design keeps in a form of its own it is never said
    // that this was all.
    const calls = (unresolved) =>
      version("function:f", { id: "f" }, [
        { kind: "call", targetName: "g", unresolved },
      ]);
    assert.deepEqual(says(calls(false), calls(true)), [
      "It calls “g”, which is not found any more, or there twice.",
      "perhaps",
    ]);
    // The text of a document is all of it, that of a type is not.
    const text = (kind, data) => {
      const { entity, ...rest } = version(`${kind}:a`, data);
      return { entity: { ...entity, kind }, ...rest };
    };
    const lines = "Only its line breaks and spaces are different.";
    for (const [kind, more] of [
      ["heading", []],
      ["type", ["perhaps"]],
    ])
      assert.deepEqual(says(text(kind, "Use\nit"), text(kind, "Use it")), [
        lines,
        ...more,
      ]);
    // When it was looked at is no change of it.
    assert.deepEqual(
      says(record({}), record({ linkReviewRevision: "two" })),
      [],
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

// ---- line-ends
test("what comes out of the editor has every line end that nobody has changed", async () => {
  const temp = await mkdtemp(join(tmpdir(), "pym-line-ends-"));
  try {
    const outfile = join(temp, "line-ends.mjs");
    await build({
      stdin: {
        contents:
          'export * from "./web/src/line-ends"; export { EditorState } from "@codemirror/state"; export { history, undo, redo, isolateHistory } from "@codemirror/commands";',
        resolveDir: resolve("."),
      },
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
    });
    const cm = await import(pathToFileURL(outfile).href);
    for (const [text, typed] of [
      ["a\r\nb\r\nc\r\n", "a\r\nx\r\nyb\r\nc\r\n"],
      ["a\nb\nc", "a\nx\nyb\nc"],
      // One that has both: a new line ends as the one before it.
      ["a\r\nb\nc\r\nd\n", "a\r\nx\r\nyb\nc\r\nd\n"],
      ["a\nb\r\nc\r\nd", "a\nx\nyb\r\nc\r\nd"],
    ]) {
      const lines = text.split(/\r\n|\n/);
      let state = cm.EditorState.create({
        doc: lines.join("\n"),
        extensions: [cm.withLineEnds(text), cm.history()],
      });
      const now = () => cm.exactText(state),
        put = (change) => (state = state.update(change).state),
        press = (does) => does({ state, dispatch: (tr) => (state = tr.state) });
      assert.equal(now(), text);
      put({ changes: { from: 2, insert: state.toText("x\ny") } });
      assert.equal(now(), typed);
      press(cm.undo);
      assert.equal(now(), text);
      // An edit from outside, that ends its lines in another way.
      const other = "a\nnew\nc\r\n";
      put({
        changes: {
          from: 0,
          to: state.doc.length,
          insert: state.toText(other),
        },
        effects: cm.lineEndsOf(other),
        annotations: cm.isolateHistory.of("full"),
      });
      assert.equal(now(), other);
      press(cm.undo);
      assert.equal(now(), text);
      press(cm.redo);
      assert.equal(now(), other);
      press(cm.undo);
      put({ changes: { from: 0, to: 2 } });
      assert.equal(now(), text.slice(text.indexOf("\n") + 1));
      press(cm.undo);
      assert.equal(now(), text);
      // One line end taken out and put back, and many edits on top of that.
      const own = { annotations: cm.isolateHistory.of("full") };
      put({ changes: { from: 1, to: 2 }, ...own });
      put({ changes: { from: 1, insert: state.toText("\n") }, ...own });
      for (let i = 0; i < 60; i++)
        put({ changes: { from: 0, insert: state.toText("z\n") }, ...own });
      for (let i = 0; i < 62; i++) press(cm.undo);
      assert.equal(now(), text);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
