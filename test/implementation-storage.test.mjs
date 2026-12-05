// SPDX-License-Identifier: MIT
// Retained code versions: storage, compression limits and legacy parts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  observationDocuments,
  decodeObservation,
} from "../dist/implementation/storage.js";
import { observeTypescript } from "../dist/implementation/typescript.js";
import {
  retainObservation,
  readImplementation,
} from "../dist/implementation/workspace.js";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
  closeStoreReadWorkers,
  exportStoreHistory,
  importStoreHistory,
} from "../dist/architecture/store.js";
import { isObservationPart } from "../dist/architecture/limits.js";
import { hash } from "../dist/shared/identity.js";
import { documentSetHash } from "../dist/architecture/history.js";
import { deflateRawSync } from "node:zlib";
import { decodePart } from "../dist/implementation/part-codec.js";
import * as studio from "../dist/studio/service.js";

const observe = (a, label = "First") =>
  observeTypescript(
    [
      { path: "a.ts", text: a, hash: hash(a) },
      {
        path: "b.ts",
        text: "import { f } from './a'; export function g() { return f(); }",
        hash: hash(
          "import { f } from './a'; export function g() { return f(); }",
        ),
      },
    ],
    { label, gitCommit: null, dirty: true },
  );

test("hash-consistent corrupt code is refused before history commit and existing versions remain usable", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-invalid-code-history-"));
  const store = await openArchitectureStore(root);
  try {
    const signal = new AbortController().signal;
    const first = await retainObservation(
      store,
      observe("export function f() { return 1; }"),
      null,
      signal,
    );
    const valid = exportStoreHistory(store);
    const bad = structuredClone(valid);
    const snapshot = bad.snapshots[0];
    const manifestRef = snapshot.documents.find(
      (d) => d.path === ".pymtheg-observed-code.json",
    );
    const manifestBlob = bad.blobs.find((b) => b.hash === manifestRef.hash);
    const manifest = JSON.parse(manifestBlob.text);
    const partRef = manifest.parts[0];
    const partBlob = bad.blobs.find((b) => b.hash === partRef.hash);
    const oldPart = partBlob.hash,
      oldManifest = manifestBlob.hash;
    partBlob.text = JSON.stringify({
      schema: "pymtheg.observed-file/v3",
      encoding: "deflate-raw-base64",
      bytes: 1,
      content: deflateRawSync(Buffer.from(partBlob.text)).toString("base64"),
    });
    partBlob.hash = hash(partBlob.text);
    partRef.hash = partBlob.hash;
    manifestBlob.text = JSON.stringify(manifest);
    manifestBlob.hash = hash(manifestBlob.text);
    for (const record of bad.snapshots) {
      for (const doc of record.documents) {
        if (doc.hash === oldPart) doc.hash = partBlob.hash;
        if (doc.hash === oldManifest) doc.hash = manifestBlob.hash;
      }
      record.contentHash = documentSetHash(record.documents);
    }
    await assert.rejects(
      () => importStoreHistory(store, bad, first.id),
      /invalid code version.*Nothing was imported/,
    );
    assert.equal((await readImplementation(store)).index.id, first.id);
    assert.deepEqual(exportStoreHistory(store), valid);
    const next = await retainObservation(
      store,
      observe("export function f() { return 2; }", "After refusal"),
      first.id,
      signal,
    );
    assert.notEqual(next.id, first.id);
    assert.equal(
      (await readImplementation(store, first.id)).graph.version.label,
      "First",
    );
  } finally {
    closeArchitectureStore(store);
    await rm(root, { recursive: true, force: true });
  }
});

test("file parts round-trip exact graph order; labels and local edits reuse unchanged parts", () => {
  const graph = observe("export function f() { return 1; }");
  const docs = observationDocuments(graph);
  assert.deepEqual(decodeObservation(docs), graph);
  assert.deepEqual(
    decodeObservation([{ path: docs[0].path, text: JSON.stringify(graph) }]),
    graph,
  );
  const relabelled = observationDocuments({
    ...graph,
    version: { ...graph.version, label: "Second" },
  });
  assert.notEqual(docs[0].text, relabelled[0].text);
  assert.deepEqual(docs.slice(1), relabelled.slice(1));
  const edited = observationDocuments(
    observe("export function f() { return 2; }"),
  );
  assert.notEqual(docs[1].text, edited[1].text);
  assert.equal(docs[2].text, edited[2].text);
  assert.throws(() => decodeObservation(docs.slice(0, 2)), /missing/);
  const corrupt = structuredClone(docs);
  corrupt[1].text += " ";
  assert.throws(() => decodeObservation(corrupt), /does not match/);
  const omitted = structuredClone(docs);
  const manifest = JSON.parse(omitted[0].text);
  manifest.order.edges.pop();
  omitted[0].text = JSON.stringify(manifest);
  assert.throws(() => decodeObservation(omitted), /omits/);
});

test("retained parts deduplicate repeated captures and survive portable history and scope removal", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-code-parts-"));
  const importedRoot = await mkdtemp(join(tmpdir(), "pym-code-parts-import-"));
  let store, imported;
  try {
    store = await openArchitectureStore(root);
    let current = null;
    const versions = [];
    for (let i = 0; i < 9; i++) {
      const graph = observe(
        `export function f() { return ${i === 8 ? 2 : 1}; }`,
        `Capture ${i}`,
      );
      const saved = await retainObservation(
        store,
        graph,
        current,
        new AbortController().signal,
      );
      assert.equal(saved.storage.newParts, i === 0 ? 3 : i === 8 ? 2 : 1);
      assert.equal(saved.storage.reusedParts, i === 0 ? 0 : i === 8 ? 1 : 2);
      current = saved.id;
      versions.push({ revision: current, graph });
    }
    const archive = exportStoreHistory(store);
    const partHashes = new Set(
      archive.snapshots.flatMap((s) =>
        s.documents.filter((d) => isObservationPart(d.path)).map((d) => d.hash),
      ),
    );
    assert.equal(partHashes.size, 3, "two original files and one changed file");
    imported = await openArchitectureStore(importedRoot);
    await importStoreHistory(imported, archive);
    for (const version of versions)
      assert.deepEqual(
        (await readImplementation(imported, version.revision)).graph,
        version.graph,
      );
    const graph = observeTypescript([], {
      label: "Removed scope",
      gitCommit: null,
      dirty: true,
    });
    await retainObservation(
      store,
      graph,
      current,
      new AbortController().signal,
    );
    const final = await readImplementation(store);
    assert.equal(
      final.documents.some((d) => isObservationPart(d.path)),
      false,
    );
    const registry = JSON.parse(
      final.documents.find((d) => d.path === ".pymtheg-sources.json").text,
    );
    assert.equal(registry.nativeDocuments.some(isObservationPart), false);
    assert.deepEqual(
      (await readImplementation(store, versions[0].revision)).graph,
      versions[0].graph,
    );
  } finally {
    if (store) closeArchitectureStore(store);
    if (imported) closeArchitectureStore(imported);
    await rm(root, { recursive: true, force: true });
    await rm(importedRoot, { recursive: true, force: true });
  }
});

test("legacy damaged active code does not block plan metadata, healthy historical code or recapture", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-legacy-damaged-code-"));
  const store = await openArchitectureStore(root);
  try {
    const signal = new AbortController().signal;
    const graph = observe("export function f() { return 1; }");
    const first = await retainObservation(store, graph, null, signal);
    const healthy = await readImplementation(store);
    const damaged = healthy.documents.map((d) =>
      d.path === ".pymtheg-observed-code.json"
        ? { ...d, text: '{"schema":"broken"}' }
        : d,
    );
    const bad = await saveStoreCheckpoint(
      store,
      "Legacy damaged version",
      "old importer",
      damaged,
    );
    await assert.rejects(readImplementation(store), /./);
    assert.equal((await readImplementation(store, bad.id, false)).graph, null);
    assert.equal(
      (await readImplementation(store, first.id)).graph.snapshotId,
      graph.snapshotId,
    );
    const next = await retainObservation(
      store,
      observe("export function f() { return 2; }"),
      bad.id,
      signal,
    );
    assert.equal((await readImplementation(store)).index.id, next.id);
    assert.equal(
      (await readImplementation(store)).graph.nodes.find((n) => n.name === "f")
        .body,
      "present",
    );
  } finally {
    await closeStoreReadWorkers(store);
    closeArchitectureStore(store);
    await rm(root, { recursive: true, force: true });
  }
});

test("bundle previews reject valid-checksum corrupt observations before saving", async () => {
  const { indexArchitecture } = await import("../dist/architecture/model.js");
  const root = await mkdtemp(join(tmpdir(), "pym-corrupt-bundle-"));
  const service = studio.createStudioService(root);
  try {
    const documents = [
      { path: ".pymtheg-observed-code.json", text: '{"schema":"broken"}' },
    ];
    const bundle = {
      schema: "pymtheg.architecture-bundle/v3",
      contentHash: documentSetHash(
        documents.map((d) => ({ path: d.path, hash: hash(d.text) })),
      ),
      index: indexArchitecture(documents),
      documents,
    };
    await assert.rejects(
      studio.previewArchitectureImport(
        service,
        "Bad",
        { bundle },
        new AbortController().signal,
      ),
      (e) => e.status === 400 && /invalid code version/.test(e.message),
    );
    await assert.rejects(
      studio.importArchitectureBundle(
        service,
        "Bad",
        bundle,
        new AbortController().signal,
      ),
      (e) => e.status === 400 && /invalid code version/.test(e.message),
    );
    assert.equal((await studio.architectureOverview(service)).index, null);
  } finally {
    await studio.close(service);
    await rm(root, { recursive: true, force: true });
  }
});

const version = { label: "Budget", gitCommit: null, dirty: true };
const file = (path, text) => ({ path, text, hash: hash(text) });
test("one expensive file degrades explicitly while other declarations and relationships survive", () => {
  const graph = observeTypescript(
    [
      file(
        "a-large.ts",
        Array.from(
          { length: 200 },
          (_, i) => `export function f${i}(){return ${i};}`,
        ).join("\n"),
      ),
      file(
        "z-small.ts",
        "export function ready(){return true;} export function run(){return ready();}",
      ),
    ],
    version,
    { fileVisitBudget: 100 },
  );
  assert.equal(graph.coverage.declarations, "partial");
  assert.ok(
    graph.limitations.some((l) =>
      /1 of 2 files.*narrower source scope.*a-large.ts/.test(l),
    ),
  );
  assert.equal(
    graph.files.find((f) => f.path === "a-large.ts").coverage.declarations,
    "partial",
  );
  assert.equal(
    graph.files.find((f) => f.path === "z-small.ts").coverage.declarations,
    "complete",
  );
  assert.ok(graph.nodes.some((n) => n.name === "ready"));
  assert.ok(
    graph.edges.some(
      (e) => e.kind === "calls" && e.targetName === "ready" && e.to,
    ),
  );
  assert.ok(!graph.nodes.some((n) => n.name === "f0"));
  assert.match(
    graph.diagnostics.find((d) => d.span.file === "a-large.ts").message,
    /2 files.*source bytes.*narrower/,
  );
  assert.deepEqual(decodeObservation(observationDocuments(graph)), graph);
});
test("dictionary storage validates references and reads legacy file parts", () => {
  const graph = observeTypescript(
    [
      file(
        "a.ts",
        "export function ready(){return true;} export function run(){return ready();}",
      ),
    ],
    version,
  );
  const docs = observationDocuments(graph),
    part = JSON.parse(docs[1].text);
  assert.equal(part.schema, "pymtheg.observed-file/v4");
  const corrupted = structuredClone(docs);
  part.nodes[0][0] = part.strings.length;
  corrupted[1].text = JSON.stringify(part);
  const manifest = JSON.parse(corrupted[0].text);
  manifest.parts[0].hash = hash(corrupted[1].text);
  corrupted[0].text = JSON.stringify(manifest);
  assert.throws(() => decodeObservation(corrupted), /dictionary reference/);
  const legacy = structuredClone(docs);
  legacy[1].text = JSON.stringify({
    schema: "pymtheg.observed-file/v1",
    file: graph.files[0],
    nodes: graph.nodes,
    edges: graph.edges,
    diagnostics: graph.diagnostics,
  });
  const old = JSON.parse(legacy[0].text);
  old.parts[0].hash = hash(legacy[1].text);
  legacy[0].text = JSON.stringify(old);
  assert.deepEqual(decodeObservation(legacy), graph);
});

test("v4 derived declaration hashes preserve legacy v2 parts and non-derived provider hashes", () => {
  const graph = observeTypescript(
    [file("a.ts", "export function f(){return 1}")],
    version,
  );
  const docs = observationDocuments(graph),
    part = JSON.parse(docs[1].text);
  const legacy = structuredClone(part);
  legacy.schema = "pymtheg.observed-file/v2";
  for (let i = 0; i < legacy.nodes.length; i++)
    if (legacy.nodes[i][7] === null) {
      legacy.nodes[i][7] = legacy.strings.length;
      legacy.strings.push(graph.nodes[i].declarationHash);
    }
  for (const edge of legacy.edges) edge.length = 7;
  const replace = (value) => {
    const changed = structuredClone(docs);
    changed[1].text = JSON.stringify(value);
    const manifest = JSON.parse(changed[0].text);
    manifest.parts[0].hash = hash(changed[1].text);
    changed[0].text = JSON.stringify(manifest);
    return changed;
  };
  assert.deepEqual(decodeObservation(replace(legacy)), graph);
  const custom = structuredClone(graph);
  custom.nodes[0].declarationHash = hash(
    "Provider-specific declaration identity",
  );
  assert.deepEqual(decodeObservation(observationDocuments(custom)), custom);
});

test("large code parts compress portably with bounded, single-layer expansion", () => {
  const source = file(
    "large.ts",
    "//" + "x".repeat(300000) + "\nexport function f() { return 1; }",
  );
  const graph = observeTypescript([source], version);
  const documents = observationDocuments(graph);
  const packed = JSON.parse(documents[1].text);
  assert.equal(packed.schema, "pymtheg.observed-file/v3");
  assert.ok(documents[1].text.length < 10000);
  assert.deepEqual(decodeObservation(documents), graph);
  assert.throws(
    () => decodePart({ ...packed, bytes: packed.bytes + 1 }),
    /size/,
  );
  const nested = Buffer.from(JSON.stringify(packed));
  assert.throws(
    () =>
      decodePart({
        ...packed,
        bytes: nested.length,
        content: deflateRawSync(nested).toString("base64"),
      }),
    /nested compression/,
  );
  const bomb = deflateRawSync(Buffer.alloc(16 * 1024 * 1024 + 1));
  assert.throws(
    () => decodePart({ ...packed, bytes: 1, content: bomb.toString("base64") }),
    /larger|length|size|buffer/i,
  );
});

test("compressed code versions reject aggregate expansion before decompressing any part", () => {
  const graph = observeTypescript(
    Array.from({ length: 5 }, (_, i) =>
      file(`f${i}.ts`, `export function f${i}() { return ${i}; }`),
    ),
    version,
  );
  const documents = observationDocuments(graph);
  const manifest = JSON.parse(documents[0].text);
  for (const document of documents.slice(1)) {
    document.text = JSON.stringify({
      schema: "pymtheg.observed-file/v3",
      encoding: "deflate-raw-base64",
      bytes: 16 * 1024 * 1024,
      content: "eA==",
    });
    manifest.parts.find((ref) => ref.path === document.path).hash = hash(
      document.text,
    );
  }
  documents[0].text = JSON.stringify(manifest);
  assert.throws(
    () => decodeObservation(documents),
    /64 MiB.*no parts were decompressed/,
  );
});
