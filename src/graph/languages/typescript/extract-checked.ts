// SPDX-License-Identifier: MIT
import { writeKind } from "./written-to.js";
import ts from "typescript";
import { otherRuntime } from "./global-types.js";
import { nodeMayDeclare } from "./node-type-globals.js";
import type { LibraryTarget } from "../../types.js";
import { fromVirtual, LIB_ROOT, toVirtual } from "./project.js";
import { receiverArms, receiverStatistics } from "./receiver-arms.js";
import { receiverOrigins } from "./receiver-origin.js";
import { noteRead } from "./read-notes.js";
import { writtenReceiver } from "./receiver-written.js";
import { libraryKey } from "./library.js";
import {
  LOOKUP_BUDGET,
  objectProducers,
  programWrites,
} from "./object-producers.js";
import { isInLeftOut } from "./symbols-walk.js";
import {
  anchorOf,
  bindingSpecifier,
  isLocalCallable,
  keyOf,
  localBindingKind,
  objectMember,
  unwrap,
} from "./symbols.js";
import {
  type Extraction,
  type ExtractionState,
  insideWith,
  type Lookup,
  type Meaning,
  type TargetFact,
  type Targets,
} from "./extract-context.js";

// program-reader: object-producers (scoped-readers.ts PROGRAM_READERS)
export const writesOf = new WeakMap<
  ts.Program,
  ReturnType<typeof programWrites>
>();
// program-reader: receiver-arms (scoped-readers.ts PROGRAM_READERS)
export const receiverReaders = new WeakMap<
  ts.Program,
  ReturnType<typeof receiverArms>
>();
const originReaders = new WeakMap<
  ts.Program,
  ReturnType<typeof receiverOrigins>
>();

export const TYPE_DECLARATIONS = new Set([
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.TypeParameter,
  ts.SyntaxKind.SourceFile,
]);
/** Declarations a call cannot invoke. */
export const NOT_CALLABLE = new Set([
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.EnumMember,
  ts.SyntaxKind.TypeParameter,
]);
export const TYPE_ONLY = new Set([
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.TypeParameter,
]);

/** Whether a declaration stands for a name inside a function. */
const namesInFunction = (declaration: ts.Declaration): boolean =>
  (ts.isShorthandPropertyAssignment(declaration) ||
    ts.isVariableDeclaration(declaration) ||
    ts.isBindingElement(declaration) ||
    ts.isFunctionDeclaration(declaration) ||
    ts.isClassDeclaration(declaration)) &&
  !!ts.findAncestor(declaration.parent, ts.isFunctionLike);

/** The checker's symbol for a usage, resolved to targets or a reason. */
export function checkedResolution(state: ExtractionState) {
  const ex = state as Extraction;
  const {
    file,
    captured,
    checker,
    context,
    globals,
    importer,
    incompleteConfig,
    program,
  } = state;
  const unknownRuntime = otherRuntime(state.file);
  let producers: ReturnType<typeof objectProducers> | undefined;

  /** A target in a function's body that is left out (minified.ts) is known,
   * only not in the graph: nothing may take its place, and the targets beside
   * it are at most possible ones. */
  function resolveChecked(found: Lookup, meaning: Meaning): Targets {
    const known = { facts: new Map<string, TargetFact>(), leftOut: false };
    const result = resolveKnown(found, meaning, known);
    if (!known.leftOut) return result;
    const targets = [...known.facts.values()];
    return { ...result, targets, reason: "minified-code" };
  }

  function resolveKnown(
    found: Lookup,
    meaning: Meaning,
    known: { readonly facts: Map<string, TargetFact>; leftOut: boolean },
  ): Targets {
    const { facts } = known;
    const receiver = found.receiver;
    if (found.reason || !found.symbol)
      return { targets: [], reason: found.reason ?? "no-symbol", receiver };
    let libraryFacts:
      | Map<string | ts.Symbol | ts.Declaration, LibraryTarget>
      | undefined;
    let external = 0;
    let local = 0;
    let viaAlias = false;
    let firstAlias: ts.Symbol | undefined;
    let declaredSomewhere = false;
    let missingGlobalTypes = false;
    /** What a type entry that is missing could add to: no answer by itself. */
    const incomplete = new Map<
      string | ts.Symbol | ts.Declaration,
      LibraryTarget
    >();
    // C-42: the compiler symbols whose declarations gave library facts, and
    // whether any library fact is synthesised or outside the global scope.
    const librarySymbols = new Set<ts.Symbol | undefined>();
    let unmergedLibrary = false;
    let installedType = false;
    let verifyObjectProducers = false;
    const declarations: ts.Declaration[] = [];
    /** What the compiler names in a call that stays open, if all of it can be
     * listed: a part would pass for the whole. Possible only: it can have
     * dropped another of the same shape. */
    const compilerNames = (): Pick<
      Targets,
      "targets" | "possibleLibraries"
    > => {
      const libraries = [
        ...new Map([...(libraryFacts ?? []), ...incomplete]).values(),
      ];
      return external || local || libraries.some(({ symbol }) => !symbol)
        ? { targets: [] }
        : {
            targets: [...facts.values()],
            ...(libraries.length && { possibleLibraries: libraries }),
          };
    };
    const usableLocalCall = (
      anchor: ts.Node,
      declaration: ts.Declaration,
      symbol: ts.Symbol,
    ) =>
      !(found.at && insideWith(found.at)) &&
      (!ts.isClassDeclaration(anchor) || found.construct) &&
      !(
        ts.isVariableDeclaration(anchor) &&
        found.construct &&
        ts.isArrowFunction(unwrap(anchor.initializer!))
      ) &&
      ex.provenLocalCall(declaration, symbol);
    const record = (
      declaration: ts.Declaration,
      symbol: ts.Symbol,
      shorthandMember = false,
    ): boolean => {
      const target = fromVirtual(declaration.getSourceFile().fileName);
      if (target === undefined || !captured.has(target)) return false;
      if (isInLeftOut(declaration)) {
        known.leftOut = true;
        return false;
      }
      // A name of a function in another file: only the text there says what it
      // stands for, and whether it is given anything else.
      if (declaration.getSourceFile() !== file && namesInFunction(declaration))
        noteRead(declaration);
      const anchor = anchorOf(declaration);
      const member =
        !anchor &&
        (shorthandMember || !ts.isShorthandPropertyAssignment(declaration)) &&
        (meaning !== "call" ||
          (found.memberCall &&
            ((ts.isObjectLiteralExpression(declaration.parent) &&
              !declaration.getSourceFile().isDeclarationFile) ||
              // A call on a type-literal member (C-41). The receiver's
              // chain was walked before: a member the checker took from a
              // reduced union is not this one.
              ts.isTypeLiteralNode(declaration.parent)) &&
            !!found.at &&
            checker.getSignaturesOfType(
              checker.getNonNullableType(
                // A receiver typed `any`: the member's own type (flowed).
                found.flowed
                  ? checker.getTypeOfSymbol(symbol)
                  : checker.getTypeAtLocation(found.at),
              ),
              found.construct
                ? ts.SignatureKind.Construct
                : ts.SignatureKind.Call,
            ).length > 0))
          ? objectMember(declaration)
          : undefined;
      // A call or type through a local binding (a parameter, a local or
      // destructured name, a local type) names that binding; `typeof` and
      // value names keep their existing outcome.
      const local =
        !anchor &&
        !member &&
        !found.receiver &&
        !(found.at && insideWith(found.at)) &&
        (meaning === "call" ||
          meaning === "type" ||
          (meaning === "value" && !found.typeQuery))
          ? localBindingKind(declaration) && keyOf(declaration)
          : undefined;
      if (local) {
        facts.set(`${target}\0${local}`, { file: target, key: local });
        declarations.push(declaration);
        return true;
      }
      if (!anchor && !member) return false;
      if (anchor && meaning === "call") {
        if (
          ts.isEnumDeclaration(anchor) &&
          !ts.isSourceFile(anchor.parent) &&
          !ts.isModuleBlock(anchor.parent)
        )
          return false;
        if (
          isLocalCallable(anchor) &&
          (found.receiver || !usableLocalCall(anchor, declaration, symbol))
        )
          return false;
      }
      const key = anchor ? keyOf(anchor) : member!.key;
      // A flowed member's arms are its producers, one each.
      if (
        (!anchor || found.recoveredMember) &&
        !found.flowed &&
        ts.isObjectLiteralExpression(declaration.parent)
      )
        verifyObjectProducers = true;
      facts.set(`${target}\0${key}`, { file: target, key });
      declarations.push(declaration);
      return true;
    };
    const visit = (value: ts.Symbol, depth: number) => {
      let current = value;
      if (current.flags & ts.SymbolFlags.Alias) {
        viaAlias = true;
        firstAlias ??= current;
        const specifier = context.hasDenoImports && bindingSpecifier(current);
        if (
          specifier &&
          ts.isStringLiteralLike(specifier) &&
          ex.unverifiedSpecifier(specifier)
        ) {
          external++;
          return;
        }
        current = checker.getAliasedSymbol(current);
      }
      let declarations = current.declarations ?? [];
      if (found.selected && depth === 0 && current === found.symbol)
        declarations = declarations.filter(
          (declaration) => declaration === found.selected,
        );
      if (globals.hasInstalledTypes && firstAlias && declarations.length > 1) {
        const isAugmentation = (declaration: ts.Declaration) =>
          ts.isModuleDeclaration(declaration) &&
          ts.isStringLiteral(declaration.name) &&
          ts.isSourceFile(declaration.parent) &&
          ts.isExternalModule(declaration.parent);
        const specifier = bindingSpecifier(firstAlias);
        if (
          specifier &&
          ts.isStringLiteralLike(specifier) &&
          declarations.some(isAugmentation)
        ) {
          const entry = ex.specifierResolution(specifier).path;
          const source = entry && program.getSourceFile(toVirtual(entry));
          const unit = source && importer.installedUnit(source);
          if (
            unit &&
            declarations.some(
              (declaration) =>
                !isAugmentation(declaration) &&
                importer.installedUnit(declaration.getSourceFile()) === unit,
            )
          ) {
            // A module augmentation wrapper is not the declaration of an
            // export of the module, including its synthetic default.
            declarations = declarations.filter(
              (declaration) => !isAugmentation(declaration),
            );
          }
        }
      }
      if (meaning !== "any" && declarations.length > 1) {
        const filtered = declarations.filter((declaration) =>
          meaning === "type"
            ? TYPE_DECLARATIONS.has(declaration.kind)
            : meaning === "call"
              ? !NOT_CALLABLE.has(declaration.kind)
              : !TYPE_ONLY.has(declaration.kind),
        );
        if (filtered.length) declarations = filtered;
      }
      if (globals.hasInstalledTypes && declarations.length > 1)
        declarations = importer.preferOriginalDeclarations(
          declarations,
          checker,
        );
      if (
        meaning === "type" &&
        declarations.length > 1 &&
        declarations.every(ts.isInterfaceDeclaration) &&
        declarations.some((declaration) => declaration.members.length > 0) &&
        declarations.some((declaration) =>
          declaration.getSourceFile().fileName.startsWith(`${LIB_ROOT}/`),
        )
      ) {
        // An empty interface can be an installed module's original export.
        // Require an observed TypeScript standard-library declaration.
        // A stub with the native interface's bases adds no constraints.
        const nativeBases = new Set<ts.Symbol>();
        for (const declaration of globals.hasInstalledTypes
          ? declarations
          : []) {
          if (
            !declaration
              .getSourceFile()
              .fileName.startsWith(`${LIB_ROOT}/lib.dom.`)
          )
            continue;
          for (const clause of declaration.heritageClauses ?? [])
            for (const type of clause.types) {
              const base =
                !type.typeArguments?.length &&
                checker.getSymbolAtLocation(type.expression);
              if (base) nativeBases.add(base);
            }
        }
        declarations = declarations.filter(
          (declaration) =>
            declaration.members.length > 0 ||
            declaration.typeParameters?.length ||
            importer.installedUnit(declaration.getSourceFile())?.ecosystem !==
              "npm" ||
            declaration.heritageClauses?.some((clause) =>
              clause.types.some((type) => {
                const base =
                  !type.typeArguments?.length &&
                  checker.getSymbolAtLocation(type.expression);
                return !base || !nativeBases.has(base);
              }),
            ),
        );
      }
      if (
        globals.hasInstalledTypes &&
        meaning === "call" &&
        found.at?.kind === ts.SyntaxKind.SuperKeyword &&
        declarations.length > 1 &&
        declarations.every(ts.isInterfaceDeclaration)
      ) {
        // A constructor interface may be augmented with static members
        // without contributing a declaration of the constructor call.
        const constructors = declarations.filter((declaration) =>
          declaration.members.some(ts.isConstructSignatureDeclaration),
        );
        if (constructors.length) declarations = constructors;
      }
      // A mapped member has no declaration: the mapping's alias names it.
      const mapped =
        !declarations.length &&
        depth === 0 &&
        receiver &&
        found.name !== undefined &&
        !incompleteConfig &&
        importer.mappedMemberTarget(
          checker.getTypeAtLocation(receiver),
          found.name,
          checker,
        );
      if (mapped) {
        (libraryFacts ??= new Map()).set(importer.targetKey(mapped), mapped);
        unmergedLibrary = true;
        declaredSomewhere = true;
        return;
      }
      if (!declarations.length) external++;
      else declaredSomewhere = true;
      for (const declaration of declarations) {
        if (ts.isShorthandPropertyAssignment(declaration) && depth < 8) {
          const shorthand =
            checker.getShorthandAssignmentValueSymbol(declaration);
          if (shorthand) {
            const value = shorthand.valueDeclaration;
            // Preserve existing shorthand links to named functions. For a
            // proven scoped callable the receiver guard excludes that route;
            // the independently declared property is the member target.
            if (
              found.memberCall &&
              value &&
              shorthand.declarations?.length === 1 &&
              isLocalCallable(value) &&
              usableLocalCall(value, value, shorthand) &&
              record(declaration, current, true)
            )
              continue;
            visit(shorthand, depth + 1);
            continue;
          }
        }
        const source = declaration.getSourceFile();
        const unit = importer.declarationUnit(source);
        if (unit) {
          const namespace =
            globals.hasInstalledTypes &&
            !receiver &&
            meaning !== "call" &&
            declarations.length === 1 &&
            ts.isSourceFile(declaration) &&
            firstAlias &&
            ex.installedNamespaceBinding(firstAlias, source);
          const proved =
            !incompleteConfig &&
            (namespace ||
              importer.targetOf(declaration, unit, checker) ||
              (globals.hasInstalledTypes &&
                receiver &&
                importer.installedUnit(source) === unit &&
                importer.inlineMemberTarget(declaration, unit, checker)));
          if (proved) {
            if (meaning === "type" && importer.installedUnit(source))
              installedType = true;
            // A missing requested type entry may declare or merge into any
            // global; a runtime other than node declares its own globals.
            // Their facts come only from their declarations. Node expected
            // and absent from the program: its installed declarations, when
            // there are some, say which globals it declares or merges into.
            if (
              (globals.incompleteGlobals ||
                unknownRuntime ||
                ex.missingTypes ||
                (ex.missingNode &&
                  (!context.nodeGlobals ||
                    nodeMayDeclare(context.nodeGlobals, declaration)))) &&
              ex.environmentDeclaration(declaration)
            ) {
              missingGlobalTypes = true;
              incomplete.set(importer.targetKey(proved), proved);
              continue;
            }
            // A selected declaration can arrive through another package or a
            // typed return. The use site's manifest does not pin that route.
            (libraryFacts ??= new Map()).set(
              importer.targetKey(proved),
              proved,
            );
            if (namespace || !ex.environmentDeclaration(declaration))
              unmergedLibrary = true;
            else librarySymbols.add(ex.declaredSymbol(declaration));
          } else if (ex.inCheckout(declaration)) {
            if (!record(declaration, current)) local++;
          } else external++;
          continue;
        }
        const target = fromVirtual(source.fileName);
        if (target === undefined || !captured.has(target)) {
          external++;
          continue;
        }
        if (!record(declaration, current)) local++;
      }
    };
    // C-41: a member call's receiver chain is walked to its producers. The
    // checker can have reduced a union of identical types to one arm and
    // named that arm's member only; the arms' members replace it then, and
    // a receiver the walk cannot follow leaves the call unresolved.
    if (found.flowed) for (const member of found.flowed) visit(member, 0);
    else if (
      meaning === "call" &&
      found.memberCall &&
      receiver &&
      found.name !== undefined
    ) {
      // program-reader: receiver-arms (scoped-readers.ts PROGRAM_READERS)
      let arms = receiverReaders.get(program);
      if (!arms) {
        arms = receiverArms(checker, writeKind, program);
        receiverReaders.set(program, arms);
      }
      let verdict = arms.verdict(receiver, found.name, found.symbol);
      if (verdict === "unverified") {
        // program-reader: receiver-arms (scoped-readers.ts PROGRAM_READERS)
        let origins = originReaders.get(program);
        if (!origins)
          originReaders.set(program, (origins = receiverOrigins(checker)));
        if (origins(receiver, found.symbol)) verdict = undefined;
      }
      // Keep the existing interface fallback. A class member, like a
      // literal member, can belong to just one producer of a reduced
      // receiver type (C-66).
      if (verdict === "unverified") {
        const declarations = found.symbol.declarations ?? [];
        // A member of the receiver's written type (an interface, type
        // literal or class member) is what the call goes through, whatever
        // value flows in: the checker's answer stands. An object literal's
        // member is a function value, named only when its producers are
        // known; an inferred receiver type can be a union the checker
        // reduced (C-41).
        const written =
          declarations.length > 0 &&
          !declarations.some((declaration) =>
            ts.isObjectLiteralExpression(declaration.parent),
          ) &&
          writtenReceiver(checker, receiver);
        const needsProducer = (declaration: ts.Declaration) =>
          !written &&
          (ts.isObjectLiteralExpression(declaration.parent) ||
            ts.isTypeLiteralNode(declaration.parent) ||
            ts.isClassLike(declaration.parent));
        if (!declarations.length || declarations.some(needsProducer)) {
          visit(found.symbol, 0);
          return {
            ...compilerNames(),
            reason: "receiver-unverified",
            receiver,
          };
        }
        receiverStatistics.keptOther++;
        visit(found.symbol, 0);
      } else if (verdict) {
        for (const member of verdict) visit(member, 0);
        if (local)
          return {
            targets: [],
            // Several producers, one of whose members has no target.
            reason: verdict.some((member) =>
              member.declarations?.some((declaration) =>
                ts.isObjectLiteralExpression(declaration.parent),
              ),
            )
              ? "multiple-object-producers"
              : "reduced-receiver",
            receiver,
          };
      } else visit(found.symbol, 0);
    } else visit(found.symbol, 0);
    if (
      !external &&
      !local &&
      !installedType &&
      (libraryFacts?.size || incomplete.size) &&
      receiver &&
      !found.flowed &&
      found.name !== undefined &&
      // Qualified types use the compiler's namespace lookup. The value type
      // of that namespace can be `any` even when the type reference is known.
      !(meaning === "type" && ts.isQualifiedName(receiver.parent))
    ) {
      // A transient union symbol can omit an arm answered by an index
      // signature or by no declaration. Recheck each member before accepting
      // a complete set containing an outside target.
      const type = checker.getTypeAtLocation(receiver);
      const access =
        found.at && ts.isElementAccessExpression(found.at)
          ? found.at
          : found.at?.parent;
      const optional =
        access &&
        (ts.isPropertyAccessExpression(access) ||
          ts.isElementAccessExpression(access)) &&
        ts.isOptionalChain(access);
      const checked = optional ? checker.getNonNullableType(type) : type;
      if (checked.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) external++;
      else if (checked.isUnion()) {
        for (const part of checked.types) {
          const member = checker.getPropertyOfType(part, found.name);
          if (member?.declarations?.length) visit(member, 0);
          else external++;
        }
      }
    }
    if (!external && !local && verifyObjectProducers) {
      // program-reader: object-producers (scoped-readers.ts PROGRAM_READERS)
      let writes = writesOf.get(program);
      if (!writes) {
        writes = programWrites(program, checker, writeKind);
        writesOf.set(program, writes);
      }
      producers ??= objectProducers(checker, writes);
      const looked =
        receiver && found.name !== undefined
          ? producers(receiver, found.name)
          : undefined;
      // The lookup stopped at its read budget: unresolved, said so.
      if (looked === LOOKUP_BUDGET)
        return { targets: [], reason: "analysis-budget", receiver };
      const members = looked;
      const verified =
        members &&
        declarations.every((declaration) => members.includes(declaration));
      if (verified) {
        for (const member of members) {
          if (declarations.includes(member)) continue;
          const name = (member as ts.NamedDeclaration).name;
          const symbol = name && checker.getSymbolAtLocation(name);
          if (!symbol || !record(member, symbol, true)) {
            local++;
            break;
          }
        }
      }
      if (!verified || local)
        return {
          ...compilerNames(),
          reason:
            members && members.length > 1
              ? "multiple-object-producers"
              : "object-producer-unverified",
          receiver,
        };
    }
    const targets = [...facts.values()];
    const libraries = libraryFacts && [...libraryFacts.values()];
    if (
      libraries &&
      libraries.length > 1 &&
      new Set(libraries.map(libraryKey)).size !== libraries.length
    )
      return { targets: [], reason: "ambiguous-library-declaration", receiver };
    if (!external && !local && !missingGlobalTypes) {
      const specifier =
        context.unbuilt && firstAlias && bindingSpecifier(firstAlias);
      const viaSpecifier =
        specifier && ts.isStringLiteralLike(specifier) ? specifier : undefined;
      const unbuiltEntry =
        viaSpecifier && context.unbuilt?.forSpecifier(viaSpecifier);
      // C-42: one global symbol declared in several library units, unless
      // any of the units is in conflict (deny by default: any diagnostic of
      // the declaration checker, asked of the compiler; see
      // conflictingUnitPairs).
      const [mergedSymbol] = librarySymbols;
      const merged =
        !!libraries &&
        !found.described &&
        libraries.length > 1 &&
        !targets.length &&
        !unmergedLibrary &&
        librarySymbols.size === 1 &&
        !!mergedSymbol &&
        new Set(libraries.map(({ ecosystem, unit }) => `${ecosystem}\0${unit}`))
          .size > 1 &&
        !ex.unitsConflict(libraries);
      return {
        targets,
        viaAlias,
        receiver,
        declarations,
        ...(libraries && { libraryFacts: libraries }),
        ...(merged && { mergedGlobal: true }),
        ...(unbuiltEntry && { unbuiltEntry }),
        ...(viaSpecifier && { viaSpecifier }),
      };
    }
    // An alias whose module did not resolve keeps that module's reason.
    const moduleFailure =
      external &&
      !targets.length &&
      ((firstAlias && ex.bindingReason(firstAlias)) ||
        (receiver && ex.receiverReason(receiver)));
    const result: Targets = {
      ...(missingGlobalTypes && !local ? compilerNames() : { targets }),
      reason: local
        ? "local"
        : missingGlobalTypes
          ? "missing-global-types"
          : moduleFailure || "external",
      viaAlias,
      receiver,
      ...(!targets.length && !declaredSomewhere ? { noAnswer: true } : {}),
    };
    return result;
  }
  /**
   * The members a call on a receiver the checker types `any` reaches: the
   * types of the values that flow into the receiver (receiver-arms.ts).
   */
  function flowedMembers(
    receiver: ts.Expression,
    name: string,
  ): readonly ts.Symbol[] | undefined {
    // program-reader: receiver-arms (scoped-readers.ts PROGRAM_READERS)
    let arms = receiverReaders.get(program);
    if (!arms) {
      arms = receiverArms(checker, writeKind, program);
      receiverReaders.set(program, arms);
    }
    return arms.flowed(receiver, name);
  }
  return { resolveChecked, flowedMembers };
}
