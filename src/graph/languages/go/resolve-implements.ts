// SPDX-License-Identifier: MIT
import type { AddedLink, GraphSymbol } from "../../types.js";
import { resolutionData } from "../../doc-comment.js";
import { count } from "../../work.js";
import { contentHash } from "../../identity.js";
import { type FileFact, GO_MODULE_VERSION, TYPE_KINDS } from "./model.js";
import type { InterfaceMethod, View } from "./resolver-types.js";
import { hasMethod, interfaceMethods } from "./resolve-identity.js";
import { compareText, push2 } from "./resolve-index.js";
import { embedsExternal } from "./resolve-reach.js";
import {
  hiddenAnswers,
  importGraph,
  type ImplementsReuse,
  pairKey,
  type Previous,
  previousFor,
} from "./resolve-implements-reuse.js";
import { directoryOf } from "./gomod.js";
import { pkgOf } from "./resolve-scope.js";
import { viewOf } from "./resolve-select.js";
import type { GoResolver } from "./resolve.js";

/** C-56: the name a build's implements decisions are kept under. */
export const IMPLEMENTS = "go:implements";

/** C-56: the lossless resolver's own value (its decisions differ). */
export const IMPLEMENTS_LOSSLESS = "go:implements:lossless";

/** C-56: whether a kept value is made again and compared before use. */
export const checkKept = () =>
  process.env.PYMTHEG_TEST === "1" || process.env.PYMTHEG_CHECK_KEPT === "1";

/**
 * C-56b: the implements pass's decisions, by symbol id, in the order made:
 * interfaces with a known, nonempty source-only method set (`complete`);
 * type/interface pairs that remain possible (`possible`); and pairs that
 * pass the source-only structural check (`implementers`), each with a
 * pointer-receiver flag and a signature-identity annotation of
 * `identical`, `different` or `unknown`. Structural matches, not verified
 * implementations.
 */
export interface ImplementsDecisions {
  complete: string[];
  possible: [type: string, iface: string][];
  implementers: [
    type: string,
    iface: string,
    pointerReceiver: boolean,
    identity: "identical" | "different" | "unknown",
  ][];
}

/** Where a build leaves its record in the run's own state (`runState`). */
const HANDED = "go:implements:handed:";
/** The key a session keeps a build's record under (its own key is inside). */
const RECORD = "record";

/** A build's decisions, the key they were made under, and what the next
 * build needs to make them again incrementally. */
interface ImplementsRecord {
  key: string;
  decisions: ImplementsDecisions;
  reuse: ImplementsReuse;
}

export function implementsLinks(r: GoResolver, added: AddedLink[]): void {
  // C-56: the decisions are used again under a key of everything they are
  // made from: a session keeps them, and within one index run a build hands
  // them to the next (the notes build to the resolution build, which see
  // the same files) through the run's own state, which ends with the run.
  // Under another key they are made again, from the last record where an
  // edit cannot change them (C-56c). The resolver that ignores lossy
  // packages has its own (the mode is in the key; its decisions differ).
  const kept = r.context.kept;
  const name = r.ignoreLossy ? IMPLEMENTS_LOSSLESS : IMPLEMENTS;
  const parts = implementsKeyParts(r);
  const fromKept = kept?.get(name, RECORD) as ImplementsRecord | undefined;
  const run = r.context.runState;
  const made = run?.get(HANDED + name) as ImplementsRecord | undefined;
  run?.delete(HANDED + name);
  const exact = [fromKept, made].find(
    (record) => record?.key === parts.key && knowsAll(r, record.decisions),
  );
  let record: ImplementsRecord;
  if (exact) {
    count(
      exact === fromKept ? "go.implementsReused" : "go.implementsHandedOver",
    );
    record = exact;
    // Under the tests, and when asked (seeded edits), the kept value is
    // made again and must be identical, or the run fails.
    if (checkKept()) {
      if (
        JSON.stringify(implementsDecisions(r)) !==
        JSON.stringify(exact.decisions)
      )
        throw Error(
          "C-56: the kept implements decisions differ from a recomputation",
        );
      count("go.implementsChecked");
    }
  } else {
    const last = made ?? fromKept;
    const previous =
      last &&
      previousFor(r, last.decisions, last.reuse, parts.global, parts.files);
    count(previous ? "go.implementsUpdated" : "go.implementsMade");
    const { decisions, hidden } = makeDecisions(r, previous);
    // Under the tests, decisions made again from a previous record must be
    // those of the whole pass.
    if (
      previous &&
      checkKept() &&
      JSON.stringify(implementsDecisions(r)) !== JSON.stringify(decisions)
    )
      throw Error(
        "C-56c: implements decisions made again from the last differ from the whole pass",
      );
    record = {
      key: parts.key,
      decisions,
      reuse: {
        global: parts.global,
        files: parts.files.map(([path, part]) => [
          path,
          part,
          directoryOf(path),
        ]),
        packages: importGraph(r),
        hidden,
      },
    };
  }
  // Saved for the next session too (session-saved.ts): it is checked as
  // a kept one, by its key and `previousFor`, before anything is reused.
  kept?.set(name, RECORD, record, { save: true });
  // Handed on to the next build, unless it was taken from the last one.
  if (record !== made) run?.set(HANDED + name, record);
  const decisions = record.decisions;
  // Under the test suite the decisions cross JSON before they are used, so
  // every Go test shows they are plain data, as a kept value must be.
  applyImplements(
    r,
    process.env.PYMTHEG_TEST === "1"
      ? (JSON.parse(JSON.stringify(decisions)) as ImplementsDecisions)
      : decisions,
    added,
  );
}

type KeyFile = GoResolver["context"]["files"][number];
/**
 * C-56: each file's part of `implementsKey`, kept on its record while the
 * record and its symbols are the same objects. A session's kept inputs hand
 * an unchanged file over as it was, so a run hashes only the files that
 * changed. A record may reach more than one build (notes, resolution,
 * lossless), each with its own symbol objects: one part per build is kept.
 */
const fileParts = new WeakMap<
  KeyFile,
  { symbols: readonly GraphSymbol[]; part: string }[]
>();
const BUILDS = 3;

/** One file's facts in the key (see `implementsKey`), as a digest. */
function filePart(file: KeyFile, fileSymbols: readonly GraphSymbol[]): string {
  const place = (a: GraphSymbol, b: GraphSymbol) =>
    a.range.start - b.range.start ||
    a.range.end - b.range.end ||
    compareText(a.key, b.key);
  const data = file.result.data as
    | { go?: FileFact; toolchain?: unknown }
    | undefined;
  const fact = data?.go;
  const symbols = [...fileSymbols].sort(place);
  const position = new Map(symbols.map((symbol, index) => [symbol.key, index]));
  const embeds = file.result.links
    .filter((link) => link.kind === "embeds")
    .sort(
      (a, b) =>
        a.range.start - b.range.start ||
        a.range.end - b.range.end ||
        compareText(a.targetName, b.targetName),
    );
  return contentHash(
    JSON.stringify([
      file.result.status,
      fact
        ? [
            fact.package ?? null,
            fact.imports.map((item) => [item.path, item.alias ?? null]),
            fact.build ?? null,
            fact.goos ?? null,
            fact.goarch ?? null,
            fact.test,
          ]
        : null,
      symbols.map((symbol) => [
        symbol.kind,
        symbol.name,
        symbol.identity,
        symbol.id,
        // Its resolution data: no doc comment or token fingerprint, which
        // no resolution reads and a body edit changes.
        resolutionData(symbol.data),
      ]),
      embeds.map((link, index) => {
        const embed = link.data as
          | { t?: unknown; pointer?: boolean }
          | undefined;
        return [
          position.get(link.sourceKey ?? "") ?? null,
          link.targetName,
          embed?.t ?? null,
          embed?.pointer ?? null,
          link.range.start === embeds[index - 1]?.range.start,
        ];
      }),
      data?.toolchain ?? null,
    ]),
  );
}

/**
 * C-56: what the implements decisions are made from (review: the first
 * key, file surfaces, missed a function added under another build
 * constraint, the order of a function and a same-named alias, a failed
 * file moving, and the resolver mode). It is a digest of:
 * - the resolver mode, the Go module version and the module id;
 * - every context file's path, content hash, status and dependency stamp;
 * - the complete Go file inventory, each by path and parse state, with
 *   its package, imports, build constraints, GOOS/GOARCH and test
 *   membership, every declaration in source order (ordinary functions
 *   included: kind, name, identity, id and resolution data, which hold
 *   signatures, fields, receivers and types), its embeds in order (owner, target,
 *   pointer, coinciding starts) and its toolchain status.
 * Positions are not in it, only order, so a body edit that changes no
 * declaration keeps it. Every type id the value can name is a
 * declaration's id.
 */
export function implementsKey(r: GoResolver): string {
  return implementsKeyParts(r).key;
}
/** `implementsKey`, with its parts: each Go file's, and the rest's. */
export function implementsKeyParts(r: GoResolver): {
  key: string;
  files: (readonly [string, string])[];
  global: string;
} {
  const byFile = new Map<string, GraphSymbol[]>();
  for (const symbol of r.context.symbols)
    if (symbol.module === r.moduleId) push2(byFile, symbol.file, symbol);
  const files = r.context.files
    .filter((file) => file.module === r.moduleId)
    .map((file) => {
      const symbols = byFile.get(file.path) ?? [];
      const parts = fileParts.get(file) ?? [];
      const held = parts.find(
        (entry) =>
          entry.symbols.length === symbols.length &&
          entry.symbols.every((symbol, index) => symbol === symbols[index]),
      );
      if (held) {
        // Under the tests, and when asked (seeded edits), a kept part is
        // made again and must be identical, or the run fails.
        if (checkKept() && filePart(file, symbols) !== held.part)
          throw Error("C-56: a kept implements key part differs from a remake");
        return [file.path, held.part] as const;
      }
      count("go.implementsKeyParts");
      const part = filePart(file, symbols);
      fileParts.set(file, [{ symbols, part }, ...parts].slice(0, BUILDS));
      return [file.path, part] as const;
    })
    .sort((a, b) => compareText(a[0], b[0]));
  const contexts = r.context.contextFiles
    .map(
      (file) =>
        [file.path, file.hash, file.status, file.dependency ?? null] as const,
    )
    .sort((a, b) => compareText(a[0], b[0]));
  // Facts derived from every file this resolver is given, Go or not
  // (review: a TypeScript fixture in testdata/src/io makes `io` a checkout
  // directory, not the standard library).
  const directories = [...r.fileDirectories].sort(compareText);
  const vendorRoots = [...r.vendorRoots].sort(compareText);
  const global = contentHash(
    JSON.stringify([
      "C-56",
      r.ignoreLossy ? "lossless" : "normal",
      GO_MODULE_VERSION,
      r.moduleId,
      contexts,
      directories,
      vendorRoots,
    ]),
  );
  return {
    key: contentHash(JSON.stringify([global, files])),
    files,
    global,
  };
}

/** Every id the decisions name is a symbol of this build. */
export function knowsAll(
  r: GoResolver,
  decisions: ImplementsDecisions,
): boolean {
  const has = (id: string) => r.symbolsById.has(id);
  return (
    decisions.complete.every(has) &&
    decisions.possible.every(([type, iface]) => has(type) && has(iface)) &&
    decisions.implementers.every(([type, iface]) => has(type) && has(iface))
  );
}

/**
 * C-56b: the implements pass as a value: every decision it makes, by
 * symbol id and in the order it makes them, with nothing that closes over
 * this resolver. `applyImplements` turns it into this run's dispatch sets
 * and links.
 */
export function implementsDecisions(r: GoResolver): ImplementsDecisions {
  return makeDecisions(r, undefined).decisions;
}

/**
 * The implements pass, using `previous` decisions where they stand (C-56c):
 * a pair whose type and interface are both in clean packages, and whose
 * hidden-method answers did not change, keeps its previous decision. The
 * order and every decision are those of the whole pass.
 */
function makeDecisions(
  r: GoResolver,
  previous: Previous | undefined,
): { decisions: ImplementsDecisions; hidden: [string, string | null][] } {
  const hidden = hiddenAnswers(r, previous);
  let reused = 0;
  const decisions: ImplementsDecisions = {
    complete: [],
    possible: [],
    implementers: [],
  };
  const interfaces: {
    iface: GraphSymbol;
    methods: Map<string, InterfaceMethod>;
  }[] = [];
  const types: { type: GraphSymbol; receiverNames?: ReadonlySet<string> }[] =
    [];
  const noMethods = new Set<string>();
  for (const symbol of r.symbolsById.values()) {
    if (!TYPE_KINDS.has(symbol.kind)) continue;
    // A failure on one declaration (pathological input) leaves it out: an
    // interface left out has no known implementers, so its sets stay open.
    let view: View;
    try {
      view = viewOf(r, symbol);
    } catch {
      continue;
    }
    if (view.iface) {
      // Defined types/aliases over an interface share its method set; dispatch
      // maps them to that interface.
      if (view.iface.length !== 1 || view.iface[0] !== symbol) continue;
      let methods: Map<string, InterfaceMethod> | undefined;
      try {
        methods = interfaceMethods(r, symbol);
      } catch {
        methods = undefined;
      }
      if (methods?.size) {
        interfaces.push({ iface: symbol, methods });
        decisions.complete.push(symbol.id);
      }
    } else if (
      symbol.kind !== "alias" ||
      (symbol.data as { shape?: string } | undefined)?.shape
    ) {
      const pkg = pkgOf(r, symbol);
      // A defined type with nothing embedded, fully known: its method set
      // is the methods declared on it (a defined type over another type
      // gains that type's fields, not its methods; anything it promotes
      // shows as embedded).
      const flat =
        symbol.kind !== "alias" &&
        !view.unknown &&
        !view.uncertain &&
        view.embedded.length === 0;
      const receiverNames = flat
        ? ((pkg && r.memberMethodNames.get(`${pkg.key}\u0000${symbol.name}`)) ??
          noMethods)
        : undefined;
      types.push({
        type: symbol,
        ...(receiverNames ? { receiverNames } : {}),
      });
    }
  }
  // Interfaces by each method name they require, in order.
  const byName = new Map<string, number[]>();
  interfaces.forEach(({ methods }, index) => {
    for (const name of new Set([...methods.values()].map((m) => m.name)))
      push2(byName, name, index);
  });
  let skipped = 0;
  for (const { type, receiverNames } of types) {
    // A type with nothing embedded (`receiverNames`, its declared methods)
    // cannot promote any method: a required name it does not declare
    // refutes the pair at that method's check, whatever comes before it,
    // so only interfaces whose every name it declares are checked. The name
    // index includes all build variants and aliases of the receiver, so
    // presence alone still requires the normal selector and signature
    // checks below.
    const candidates =
      receiverNames && namedBy(byName, interfaces, receiverNames);
    skipped += candidates ? interfaces.length - candidates.length : 0;
    for (const index of candidates ?? interfaces.keys()) {
      const { iface, methods } = interfaces[index]!;
      if (
        previous &&
        !previous.dirty(type) &&
        !previous.dirty(iface) &&
        !(
          embedsExternal(r, type) &&
          [...methods.values()].some(
            ({ name, access }) =>
              access !== undefined && hidden.changed(name, access),
          )
        )
      ) {
        reused++;
        const pair = pairKey(type.id, iface.id);
        if (previous.possible.has(pair)) {
          decisions.possible.push([type.id, iface.id]);
          const implementer = previous.implementers.get(pair);
          if (implementer) decisions.implementers.push(implementer);
        }
        continue;
      }
      let byValue = true;
      let byPointer = true;
      let refuted = false;
      let unknown = false;
      let identity: boolean | undefined = true;
      for (const { name, sig, access } of methods.values()) {
        let has: ReturnType<typeof hasMethod>;
        try {
          has = hasMethod(r, type, name, sig, access);
        } catch {
          // A failure (pathological input) proves nothing: unknown.
          has = { value: false, pointer: false, unknown: true };
        }
        // An external type cannot declare another package's unexported method but
        // can inherit it from a carrier that outside code can reach: a project type
        // embedding any external type then cannot be ruled out.
        const inherited =
          !has.pointer &&
          !has.unknown &&
          access !== undefined &&
          embedsExternal(r, type) &&
          hidden.carrier(name, access) !== null;
        if (has.unknown || inherited) {
          unknown = true;
          continue;
        }
        byValue &&= has.value;
        byPointer &&= has.pointer;
        if (has.identity === false) identity = false;
        else if (has.identity === undefined && identity !== false)
          identity = undefined;
        if (!has.pointer) {
          refuted = true;
          break;
        }
      }
      if (refuted) continue;
      // Not refuted: a possible implementer, so dispatch must list its method.
      decisions.possible.push([type.id, iface.id]);
      // A type whose every interface method is matched by name and count gets
      // an `implements` link, never definite (no-toolchain fallback): it is
      // unresolved with the interface kept in `data.interfaceId`, and the
      // identity comparison only annotates it.
      if (unknown) continue;
      decisions.implementers.push([
        type.id,
        iface.id,
        !byValue,
        identity === true
          ? "identical"
          : identity === false
            ? "different"
            : "unknown",
      ]);
    }
  }
  count("go.typeInterfacePairs", types.length * interfaces.length);
  count("go.typeInterfacePairsSkipped", skipped);
  count("go.typeInterfacePairsReused", reused);
  count("go.implementsHiddenKeys", hidden.answers.size);
  return { decisions, hidden: hidden.kept() };
}

/**
 * The interfaces (by index, in order) every one of whose method names is in
 * `names`.
 */
function namedBy(
  byName: ReadonlyMap<string, number[]>,
  interfaces: readonly { methods: Map<string, InterfaceMethod> }[],
  names: ReadonlySet<string>,
): number[] {
  // Each interface is judged once, whether it is taken or not.
  const seen = new Set<number>();
  const found: number[] = [];
  for (const name of names)
    for (const index of byName.get(name) ?? []) {
      if (seen.has(index)) continue;
      seen.add(index);
      if (
        [...interfaces[index]!.methods.values()].every((m) => names.has(m.name))
      )
        found.push(index);
    }
  return found.sort((a, b) => a - b);
}

/** This run's dispatch sets and `implements` links from the decisions. */
export function applyImplements(
  r: GoResolver,

  decisions: ImplementsDecisions,
  added: AddedLink[],
): void {
  const symbol = (id: string) => r.symbolsById.get(id)!;
  for (const id of decisions.complete) r.complete.add(id);
  for (const [type, iface] of decisions.possible)
    push2(r.possible, iface, symbol(type));
  for (const [
    typeId,
    ifaceId,
    pointerReceiver,
    identity,
  ] of decisions.implementers) {
    const type = symbol(typeId);
    const iface = symbol(ifaceId);
    push2(r.implementers, ifaceId, type);
    if (r.context.resolutionFiles && !r.context.resolutionFiles.has(type.file))
      continue;
    // Every interface method matched by name, with a signature identical by
    // Go type identity (counting methods promoted through embedding; any
    // part not known leaves `unknown`): the type implements the interface.
    // A generic interface is implemented only by instantiations: withheld.
    const proven =
      identity === "identical" &&
      !(iface.data as { generic?: boolean } | undefined)?.generic;
    added.push({
      key: `implements:${type.key}:${iface.id}`,
      file: type.file,
      sourceId: type.id,
      kind: "implements",
      targetName: iface.name,
      range: type.range,
      ...(proven ? { targetId: iface.id } : {}),
      data: proven
        ? { pointerReceiver, interfaceId: iface.id, identity }
        : {
            pointerReceiver,
            structural: true,
            unverified: "structural-match-unverified",
            interfaceId: iface.id,
            identity,
          },
    });
  }
}
