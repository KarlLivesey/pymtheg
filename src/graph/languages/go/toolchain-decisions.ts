// SPDX-License-Identifier: MIT
/**
 * The opt-in toolchain route's decisions (W3-L). Where `analyze` put a
 * go/types fact on a link (toolchain-facts.ts), the resolver's source-only
 * decision is replaced by the toolchain's for that configuration; with facts
 * for a universe without errors, the toolchain's verified pairs replace the
 * source-only `implements` links.
 *
 * It reads only the facts, the build's symbols and the files' toolchain
 * status, never the resolver's scopes or types: a fact names a declaration
 * by position, and this module finds the graph symbol declared there. The
 * resolver keeps what needs its own state: a fact's library target
 * (`toolchainLibrary`, through its library origins) and open-set reasons.
 */
import type {
  AddedLink,
  GraphLink,
  GraphSymbol,
  Json,
  ResolutionFile,
} from "../../types.js";
import { DISPATCH_LIMIT, type Decision } from "./decision.js";
import { TYPE_KINDS } from "./model.js";
import type { ToolchainFact, ToolchainPair } from "./toolchain-facts.js";

/** How the toolchain route decided a link, for the link notes. */
export interface ToolchainNote {
  upgrade: "definite" | "verified" | "external" | "library";
  from: "definite" | "candidates" | "unresolved" | "invalid";
  sourceOnly?: string;
}

const unique = <T>(items: T[]) => [...new Set(items)];

export class ToolchainDecisions {
  constructor(
    /** The build's symbols by id; read once the resolver has indexed them. */
    private readonly symbolsById: ReadonlyMap<string, GraphSymbol>,
    /** The build's files, in the resolver's order. */
    private readonly files: readonly ResolutionFile[],
    private readonly moduleId: string,
  ) {}

  private symbolsByFile?: Map<string, GraphSymbol[]>;
  /** The symbols declared in a file, in the build's order. */
  private declaredIn(file: string): readonly GraphSymbol[] {
    if (!this.symbolsByFile) {
      this.symbolsByFile = new Map();
      for (const symbol of this.symbolsById.values()) {
        const list = this.symbolsByFile.get(symbol.file);
        if (list) list.push(symbol);
        else this.symbolsByFile.set(symbol.file, [symbol]);
      }
    }
    return this.symbolsByFile.get(file) ?? [];
  }
  /** The graph symbol declared at a toolchain position (name inside its range). */
  private symbolAt([file, offset, name]: [string, number, string]):
    | GraphSymbol
    | undefined {
    let best: GraphSymbol | undefined;
    for (const symbol of this.declaredIn(file))
      if (
        symbol.name === name &&
        symbol.range.start <= offset &&
        offset < symbol.range.end &&
        (!best ||
          symbol.range.end - symbol.range.start <
            best.range.end - best.range.start)
      )
        best = symbol;
    return best;
  }

  private outside?: Set<string>;
  /** A file the toolchain's configuration leaves out (its links are source-only). */
  private outsideConfiguration(path: string): boolean {
    if (!this.outside) {
      this.outside = new Set();
      for (const file of this.files)
        if (
          (file.result.data as { toolchain?: { status?: string } } | undefined)
            ?.toolchain?.status === "outside-configuration"
        )
          this.outside.add(file.path);
    }
    return this.outside.has(path);
  }

  private describe(id: string): string {
    const symbol = this.symbolsById.get(id);
    return symbol ? `${symbol.file}:${symbol.identity}` : id;
  }

  /**
   * What the source-only route decided, for the report, and its definite
   * target (a symbol id, never empty) when it had one.
   */
  private sourceState(source: Decision): {
    ids: string[];
    from: ToolchainNote["from"];
    sourceTarget: string | undefined;
  } {
    const ids = unique(source.ids);
    const from: ToolchainNote["from"] = source.invalid?.length
      ? "invalid"
      : ids.length === 1 && source.definite
        ? "definite"
        : ids.length > 1
          ? "candidates"
          : "unresolved";
    return {
      ids,
      from,
      sourceTarget: from === "definite" ? ids[0] : undefined,
    };
  }

  /**
   * The toolchain's decision for a link with a fact, or undefined (the
   * source-only decision stands). It may upgrade an unresolved, failed or
   * candidate link to a definite target, or a candidate set to a verified
   * implementer set. Where the source-only route has a different definite
   * target, the toolchain's is used for this configuration and the source's
   * is kept as `sourceOnly` (a disagreement, counted in the report).
   */
  decide(link: GraphLink, source: Decision): Decision | undefined {
    const fact = (link.data as { tc?: ToolchainFact } | undefined)?.tc;
    if (!fact) return undefined;
    const { ids, from, sourceTarget } = this.sourceState(source);
    if (fact.dir !== undefined) {
      // The package go compiles for this import, in the project's own tree
      // (for a vendored module, its vendor/ directory).
      const pkgs = [...this.symbolsById.values()].filter(
        (symbol) =>
          symbol.kind === "package" &&
          (symbol.data as { directory?: string } | undefined)?.directory ===
            (fact.dir === "." ? "" : fact.dir) &&
          !symbol.name.endsWith("_test"),
      );
      if (pkgs.length !== 1) return undefined;
      return {
        ids: [pkgs[0]!.id],
        definite: true,
        toolchain: "definite",
        from,
        ...(sourceTarget && sourceTarget !== pkgs[0]!.id
          ? { sourceOnly: this.describe(sourceTarget) }
          : {}),
      };
    }
    if (fact.at) {
      const target = this.symbolAt(fact.at);
      // Declared in a file the graph could not read: the source decision stands.
      if (!target) return undefined;
      if (fact.c === "iface" || fact.c === "typeparam") {
        // Without the implementer set (the universe had errors), the
        // interface method alone decides nothing.
        if (!fact.d) return undefined;
        const methods = fact.d.map((at) => this.symbolAt(at));
        // A method outside the graph (a failed file, or promoted from an
        // external embedded type), or an interface method (promoted from an
        // embedded interface: a nested dispatch the list does not expand):
        // not a complete set, so the source decision stands.
        if (
          methods.some(
            (method) =>
              !method ||
              (method.data as { interface?: boolean } | undefined)?.interface,
          )
        )
          return undefined;
        // Members the source-only route found in files outside this
        // configuration (other GOOS, build tags, cgo) are kept: the toolchain
        // can neither confirm nor refute them.
        const elsewhere = ids.filter((id) => {
          const symbol = this.symbolsById.get(id);
          return !!symbol && this.outsideConfiguration(symbol.file);
        });
        return {
          ids: unique([
            target.id,
            ...methods.map((method) => method!.id),
            ...elsewhere,
          ]),
          definite: false,
          dispatch: true,
          limit: DISPATCH_LIMIT,
          // Verified for the loaded packages of this configuration; a type
          // outside them (another configuration, a dependent module, a
          // dependency's type) may still implement the interface.
          open: ["external-implementers-possible"],
          toolchain: "verified",
          from,
        };
      }
      // A reference to an interface method (a method value): the identifier
      // names the interface method, but what it calls is a dispatch set; the
      // source-only set is kept.
      if (
        source.dispatch &&
        (target.data as { interface?: boolean } | undefined)?.interface
      )
        return undefined;
      return {
        ids: [target.id],
        definite: true,
        toolchain: "definite",
        from,
        ...(sourceTarget && sourceTarget !== target.id
          ? { sourceOnly: this.describe(sourceTarget) }
          : {}),
      };
    }
    // A standard-library, dependency or builtin object: the store has no
    // external symbols, so the link stays as it is, unless the source-only
    // route named a project target (a disagreement: withdrawn).
    if ((fact.ext || fact.b) && (sourceTarget || from === "invalid"))
      // A failed-file cause (a valid file the grammar could not read) is
      // withdrawn too: go/types checked this link clean.
      return {
        ids: [],
        definite: false,
        toolchain: "external",
        from,
        ...(sourceTarget ? { sourceOnly: this.describe(sourceTarget) } : {}),
      };
    return undefined;
  }

  /**
   * The note for a link whose library target came from its toolchain fact
   * (the resolver's `toolchainLibrary`), with the source-only decision.
   */
  libraryNote(source: Decision): ToolchainNote {
    const { from, sourceTarget } = this.sourceState(source);
    return {
      upgrade: "library",
      from,
      ...(sourceTarget ? { sourceOnly: this.describe(sourceTarget) } : {}),
    };
  }

  /**
   * With toolchain facts for a universe without errors, the `implements`
   * links are exactly the toolchain's verified pairs (definite, to the
   * interface); otherwise the source-only links stand.
   */
  implementsLinks(added: AddedLink[]): void {
    const pairs: { file: string; pair: ToolchainPair }[] = [];
    let universe = false;
    for (const file of this.files) {
      if (file.module !== this.moduleId) continue;
      const data = (
        file.result.data as
          | { toolchain?: { universe?: boolean; implements?: ToolchainPair[] } }
          | undefined
      )?.toolchain;
      if (data?.universe) universe = true;
      for (const pair of data?.implements ?? [])
        pairs.push({ file: file.path, pair });
    }
    if (!universe) return;
    // The toolchain lists pairs of non-generic types and interfaces among the
    // packages it loaded. A source-only link it cannot judge stands: one of a
    // generic type or interface, or one whose type or interface is declared in
    // a file outside this configuration (marked so). Only a pair whose two
    // sides were both loaded, and which go/types does not confirm, is refuted.
    const generic = (id: string | null | undefined) =>
      !!id &&
      !!(this.symbolsById.get(id)?.data as { generic?: boolean } | undefined)
        ?.generic;
    const elsewhere = (id: string | null | undefined) => {
      const symbol = id ? this.symbolsById.get(id) : undefined;
      return !!symbol && this.outsideConfiguration(symbol.file);
    };
    for (let index = added.length - 1; index >= 0; index--) {
      const link = added[index]!;
      if (link.kind !== "implements") continue;
      const iface = (link.data as { interfaceId?: string } | undefined)
        ?.interfaceId;
      if (generic(link.sourceId) || generic(iface)) continue;
      if (elsewhere(link.sourceId) || elsewhere(iface)) {
        added[index] = {
          ...link,
          data: {
            ...((link.data as { [key: string]: Json } | undefined) ?? {}),
            toolchain: {
              origin: "source-only",
              reason: "outside-configuration",
            },
          },
        };
        continue;
      }
      added.splice(index, 1);
    }
    const seen = new Set<string>();
    for (const { file, pair } of pairs) {
      const [typeOffset, ifaceFile, ifaceOffset, how] = pair;
      const type = this.typeAt(file, typeOffset);
      const iface = this.typeAt(ifaceFile, ifaceOffset);
      if (!type || !iface) continue;
      const key = `implements:${type.key}:${iface.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      added.push({
        key,
        file: type.file,
        sourceId: type.id,
        kind: "implements",
        targetName: iface.name,
        range: type.range,
        targetId: iface.id,
        data: { pointerReceiver: how === "pointer", origin: "toolchain" },
      });
    }
  }

  /** The type symbol whose declared name starts at this offset. */
  private typeAt(file: string, offset: number): GraphSymbol | undefined {
    let best: GraphSymbol | undefined;
    for (const symbol of this.declaredIn(file))
      if (
        TYPE_KINDS.has(symbol.kind) &&
        symbol.range.start <= offset &&
        offset < symbol.range.end &&
        (!best ||
          symbol.range.end - symbol.range.start <
            best.range.end - best.range.start)
      )
        best = symbol;
    return best;
  }
}
