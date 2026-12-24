// SPDX-License-Identifier: MIT
import ts from "typescript";
import { createHash } from "node:crypto";
import type { Json, SourceRange, SymbolDraft } from "../../types.js";
import {
  anchorOf,
  containerOf,
  enclosingAnchor,
  kindOf,
  memberName,
  nameOf,
  rangeOf,
} from "./symbols-anchor.js";
import { localBindingKind } from "./symbols-local.js";
import { walkedFile } from "./symbols-walk.js";
import {
  isFunctionLike,
  isJsFile,
  isScopedDeclaration,
  isStatic,
  outerExpression,
  unwrap,
} from "./symbols-syntax.js";

/**
 * Which compiler nodes are graph symbols. Every function here is purely
 * syntactic and position-based so that any Program's copy of a declaration maps
 * to the same symbol key, whichever project analysed the referring file.
 */
export {
  anchorOf,
  containerOf,
  enclosingAnchor,
  kindOf,
  nameOf,
  rangeOf,
} from "./symbols-anchor.js";
export { localBindingKind } from "./symbols-local.js";
export {
  bindingSpecifier,
  commonJsTarget,
  isCommonJsRequire,
  isEntityChain,
  isEntityName,
  isJsFile,
  isLocalCallable,
  isRequireCall,
  isScopedDeclaration,
  requireInitializer,
  returnedFunction,
  rootDeclaration,
  unwrap,
} from "./symbols-syntax.js";

/** Position-independent syntax outside an anonymous function's body. */
function callbackSite(node: ts.FunctionLikeDeclaration): unknown[] {
  const argument = outerExpression(node);
  const parent = argument.parent;
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    const position = parent.arguments?.findIndex((item) => item === argument);
    if (position !== undefined && position >= 0)
      return [
        parent.expression.getText(),
        position,
        parent.arguments!.map((item) =>
          isFunctionLike(item) ? null : item.getText(),
        ),
      ];
  }
  if (ts.isPropertyAssignment(parent)) return [parent.name.getText()];
  return [ts.SyntaxKind[parent.kind]];
}

/**
 * A hashed part of a scope or member key, from the text at `at`. C-60: the
 * hash is of the restored text (`keyNames`), so a locally bound `require`,
 * `module` or `exports`, which reaches the compiler under a fresh name that
 * depends on every captured file's text, does not change the key.
 */
const scopeKey = (at: ts.Node, parts: unknown[]) => {
  const restore = keyNames.get(at.getSourceFile()) ?? ((text: string) => text);
  // Each text part is restored before it is serialised: serialised, a name
  // can follow an escape (`\n`, `\"`) that the restore does not match.
  const restored = (part: unknown): unknown =>
    typeof part === "string"
      ? restore(part)
      : Array.isArray(part)
        ? part.map(restored)
        : part;
  return createHash("sha256")
    .update(JSON.stringify(parts.map(restored)))
    .digest("hex")
    .slice(0, 16);
};

function blockSite(block: ts.Block): unknown[] {
  const parent = block.parent;
  const kind = ts.SyntaxKind[parent.kind];
  if (ts.isIfStatement(parent))
    return [
      kind,
      parent.expression.getText(),
      parent.thenStatement === block ? "then" : "else",
    ];
  if (ts.isForStatement(parent))
    return [
      kind,
      parent.initializer?.getText(),
      parent.condition?.getText(),
      parent.incrementor?.getText(),
    ];
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent))
    return [kind, parent.initializer.getText(), parent.expression.getText()];
  if (
    ts.isWhileStatement(parent) ||
    ts.isDoStatement(parent) ||
    ts.isWithStatement(parent)
  )
    return [kind, parent.expression.getText()];
  if (ts.isCatchClause(parent))
    return [kind, parent.variableDeclaration?.getText()];
  if (ts.isTryStatement(parent))
    return [kind, parent.tryBlock === block ? "try" : "finally"];
  if (ts.isLabeledStatement(parent)) return [kind, parent.label.text];
  return [kind];
}

// Declarations under the same callback, block or case share its syntax.
// Cache just that part, never the owner-dependent walk or the side of a
// conditional member. A different name restorer requires a fresh hash.
const scopeParts = new WeakMap<
  ts.Node,
  { restore: ((text: string) => string) | undefined; part: string }
>();

function scopePart(node: ts.Node): string | undefined {
  const known = scopeParts.get(node);
  if (known && known.restore === keyNames.get(node.getSourceFile()))
    return known.part;
  let part: string;
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    part = `[callback:${scopeKey(node, [node.name?.text, node.parameters.map((p) => p.getText()), ...callbackSite(node)])}]`;
  } else if (ts.isBlock(node) && !ts.isFunctionLike(node.parent)) {
    // Keep the branch or loop header in the identity. Bare blocks can
    // share a key, so requirement links verify multiplicity separately.
    part = `[block:${scopeKey(node, blockSite(node))}]`;
  } else if (ts.isCaseClause(node) || ts.isDefaultClause(node)) {
    part = `[case:${scopeKey(node, [ts.isCaseClause(node) ? node.expression.getText() : null])}]`;
  } else return undefined;
  scopeParts.set(node, { restore: keyNames.get(node.getSourceFile()), part });
  return part;
}

function scopeOf(anchor: ts.Node, owner: ts.Node | undefined): string {
  const parts: string[] = [];
  for (
    let node: ts.Node | undefined = anchor.parent;
    node && node !== owner;
    node = node.parent
  ) {
    if (ts.isFunctionLike(node) && anchorOf(node) === owner) break;
    const part = scopePart(node);
    if (part) parts.push(part);
  }
  return parts.length ? parts.reverse().join(".") + "." : "";
}

// Identities are syntax only; a node's is asked for by its key, its symbol
// and every member's identity, so it is computed once.
const identities = new WeakMap<ts.Node, string>();
export function identityOf(anchor: ts.Node): string {
  let identity = identities.get(anchor);
  if (identity === undefined)
    identities.set(anchor, (identity = computeIdentity(anchor)));
  return identity;
}
function computeIdentity(anchor: ts.Node): string {
  if (ts.isSourceFile(anchor)) return nameOf(anchor);
  const container = containerOf(anchor);
  const prefix =
    !container || ts.isSourceFile(container) ? "" : identityOf(container) + ".";
  const literal = ts.isArrowFunction(anchor) || ts.isFunctionExpression(anchor);
  const scope =
    literal || isScopedDeclaration(anchor)
      ? scopeOf(anchor, container) || (literal ? "" : "[local].")
      : "";
  const kind = literal
    ? "[function literal]."
    : isStatic(anchor)
      ? "static "
      : "";
  return prefix + scope + kind + nameOf(anchor);
}
/**
 * A local binding's symbol (symbols-local.ts): under the declaration that
 * holds it, with that declaration's block and callback scopes, as
 * `[param].name` or `[local].name`. It ranks after named declarations.
 */
function localBindingDraft(node: ts.Node): Draft | undefined {
  const kind = localBindingKind(node);
  if (!kind) return undefined;
  const owner = enclosingAnchor(node);
  const name = ((node as ts.NamedDeclaration).name as ts.Identifier).text;
  const slot = kind === "parameter" ? "[param]." : "[local].";
  return {
    kind,
    name,
    identity: `${ts.isSourceFile(owner) ? "" : identityOf(owner) + "."}${scopeOf(node, owner)}${slot}${name}`,
    range: rangeOf(node),
    data: { scoped: true },
  };
}
/** The key of a file's module symbol. */
export const MODULE_KEY = "module";

/**
 * Each symbol's key in its file: its kind and identity (a name path, never a
 * source offset), and `~n` for the n-th later declaration sharing both, in
 * source order. A body edit leaves every other key of the file as it was, so
 * links into the file from other files keep their stored targets. Keys are
 * computed from the file's syntax alone, so a file in two programs has the
 * same keys; they are only unique within the file.
 */
const fileKeys = new WeakMap<ts.SourceFile, FileKeys>();
interface FileKeys {
  readonly keys: ReadonlyMap<ts.Node, string>;
  /** What each node that has a symbol declares, in source order. */
  readonly declared: ReadonlyMap<ts.Node, Declared>;
}
/** What a node declares: an object member, a local binding (a leaf), or the
 * symbol of a node that anchors one. */
export interface Declared {
  readonly role: "member" | "local" | "anchor";
  readonly symbol: SymbolDraft;
}
type Draft = Omit<SymbolDraft, "key">;
/**
 * How a file's compiler text spells names back to the source's (rename.ts:
 * locally bound `require`/`module`/`exports` reach the compiler under fresh
 * names). Keys are numbered by the restored kind and identity, the ones the
 * core numbers ordinals by, so two declarations whose names differ only in
 * the compiler's spelling share a group and never one key.
 */
const keyNames = new WeakMap<ts.SourceFile, (text: string) => string>();
/** The restorer stored for `file`, if any (tests, C-64). */
export const storedKeyNames = (file: ts.SourceFile) => keyNames.get(file);
export function setKeyNames(
  file: ts.SourceFile,
  restore: (text: string) => string,
): void {
  if (!fileKeys.has(file)) keyNames.set(file, restore);
}
function keysOf(file: ts.SourceFile): FileKeys {
  const known = fileKeys.get(file);
  if (known) return known;
  const groups = new Map<string, { node: ts.Node; range: SourceRange }[]>();
  const restore = keyNames.get(file) ?? ((text: string) => text);
  const drafts: [ts.Node, Declared["role"], Draft][] = [];
  for (const node of walkedFile(file).candidates) {
    const anchor = anchorOf(node);
    let role: Declared["role"] = "anchor";
    let draft: Draft | undefined;
    if (anchor === node) draft = anchorDraft(node);
    else if (!anchor) {
      draft = memberDraft(node);
      role = draft ? "member" : "local";
      draft ??= localBindingDraft(node);
    }
    if (!draft) continue;
    // An overload's later signatures share the first one's symbol.
    if (role !== "member" || overloadHead(node) === node)
      drafts.push([node, role, draft]);
    if (node === file) continue;
    const group = `${draft.kind}:${restore(draft.identity)}`;
    let members = groups.get(group);
    if (!members) groups.set(group, (members = []));
    members.push({ node, range: draft.range });
  }
  const keys = new Map<ts.Node, string>([[file, MODULE_KEY]]);
  const used = new Set<string>([MODULE_KEY]);
  for (const [group, members] of groups) {
    // Stable sort: equal ranges keep the walk's order.
    members.sort(
      (a, b) => a.range.start - b.range.start || a.range.end - b.range.end,
    );
    members.forEach(({ node }, ordinal) => {
      let key = ordinal ? `${group}~${ordinal}` : group;
      // A computed member name can spell another group's suffix.
      while (used.has(key)) key += "~";
      used.add(key);
      keys.set(node, key);
    });
  }
  const declared = new Map(
    drafts.map(([node, role, draft]): [ts.Node, Declared] => [
      node,
      { role, symbol: { key: keys.get(node)!, ...draft } },
    ]),
  );
  const found = { keys, declared };
  fileKeys.set(file, found);
  return found;
}
/** An anchor's symbol. */
function anchorDraft(node: ts.Node): Draft {
  const data: { [key: string]: Json } = {};
  if (ts.isSourceFile(node)) {
    data.declarationFile = node.isDeclarationFile;
    data.javascript = isJsFile(node);
  }
  if (isScopedDeclaration(node)) data.scoped = true;
  return {
    name: nameOf(node),
    kind: kindOf(node),
    identity: identityOf(node),
    range: rangeOf(node),
    ...(Object.keys(data).length ? { data } : {}),
  };
}
/** What a node declares, if anything. The symbol is the caller's own. */
export function declaredAt(node: ts.Node): Declared | undefined {
  const found = keysOf(node.getSourceFile()).declared.get(node);
  return found && { role: found.role, symbol: { ...found.symbol } };
}
/** Every symbol a file declares, in source order. */
export const declaredIn = (file: ts.SourceFile): SymbolDraft[] =>
  Array.from(keysOf(file).declared.values(), ({ symbol }) => ({ ...symbol }));
export function keyOf(anchor: ts.Node): string {
  const key = keysOf(anchor.getSourceFile()).keys.get(anchor);
  if (key === undefined)
    throw Error(
      `No symbol key for ${ts.SyntaxKind[anchor.kind]} in ${anchor.getSourceFile().fileName}`,
    );
  return key;
}

/**
 * The segment a type node adds to a nested type literal's identity (C-41):
 * empty for a wrapper, the position in a composite type, or `[]` for an
 * array element. Unsupported positions have no segment.
 */
function typeSegment(holder: ts.Node, value: ts.Node): string | undefined {
  if (
    ts.isParenthesizedTypeNode(holder) ||
    (ts.isTypeOperatorNode(holder) &&
      holder.operator === ts.SyntaxKind.ReadonlyKeyword)
  )
    return "";
  if (ts.isArrayTypeNode(holder)) return "[]";
  if (ts.isConditionalTypeNode(holder)) {
    // On a deferred conditional the checker can drop an `any` branch and
    // name only the other branch's member. Require the opposite result to
    // be visibly an object or never, even when an alias might hide `any`.
    let other = value === holder.trueType ? holder.falseType : holder.trueType;
    while (ts.isParenthesizedTypeNode(other)) other = other.type;
    if (
      !ts.isTypeLiteralNode(other) &&
      other.kind !== ts.SyntaxKind.NeverKeyword
    )
      return undefined;
    if (value === holder.trueType) return "[true]";
    if (value === holder.falseType) return "[false]";
  }
  if (ts.isUnionTypeNode(holder))
    return `[|${holder.types.indexOf(value as ts.TypeNode)}]`;
  if (ts.isIntersectionTypeNode(holder))
    return `[&${holder.types.indexOf(value as ts.TypeNode)}]`;
  if (ts.isTupleTypeNode(holder))
    return `[#${holder.elements.indexOf(value as ts.TypeNode)}]`;
  if (
    ts.isTypeReferenceNode(holder) &&
    holder.typeArguments?.includes(value as ts.TypeNode)
  )
    return `[<${holder.typeArguments.indexOf(value as ts.TypeNode)}>]`;
  return undefined;
}

/**
 * The first of a type literal's same-named method signatures (an overload
 * set), or the node itself. Like an interface's overloads, the set is one
 * symbol, at its first signature (C-41 review).
 */
export function overloadHead(node: ts.Node): ts.Node {
  if (!ts.isMethodSignature(node) || !ts.isTypeLiteralNode(node.parent))
    return node;
  const name = memberName(node.name);
  return (
    node.parent.members.find(
      (member) =>
        ts.isMethodSignature(member) && memberName(member.name) === name,
    ) ?? node
  );
}

/** A static object member in a named binding or a declaration's return value. */
export function objectMember(node: ts.Node): SymbolDraft | undefined {
  const head = overloadHead(node);
  if (head !== node) return objectMember(head);
  const draft = memberDraft(node);
  return draft && { key: keyOf(node), ...draft };
}
/** What no call can go to, as the type or the value of a member. */
const DATA = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.StringKeyword,
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.BigIntKeyword,
  ts.SyntaxKind.UnknownKeyword,
  ts.SyntaxKind.UndefinedKeyword,
  ts.SyntaxKind.NeverKeyword,
  ts.SyntaxKind.LiteralType,
  ts.SyntaxKind.TypeLiteral,
  ts.SyntaxKind.ArrayType,
  ts.SyntaxKind.TupleType,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateExpression,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.PrefixUnaryExpression,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.ObjectLiteralExpression,
  ts.SyntaxKind.ArrayLiteralExpression,
]);
/**
 * Whether a member of an inline type or object, one that no declaration
 * holds, is worth a symbol: it can be called, and one of an object is, by its
 * name in its own file. There are many, and most are data.
 */
function isInlineCallable(node: ts.Node): boolean {
  // A type in a JSDoc comment is not walked, so nothing in it has a key.
  if (node.flags & ts.NodeFlags.JSDoc) return false;
  if (ts.isPropertySignature(node))
    return !!node.type && !DATA.has(node.type.kind);
  if (ts.isMethodSignature(node)) return true;
  if (ts.isPropertyAssignment(node) && DATA.has(unwrap(node.initializer).kind))
    return false;
  const { members, values } = walkedFile(node.getSourceFile());
  const label = (node as ts.NamedDeclaration).name as ts.PropertyName;
  const name = (
    ts.isComputedPropertyName(label)
      ? (label.expression as ts.LiteralExpression)
      : label
  ).text;
  return members.has(name) || values.has(name);
}
function memberDraft(node: ts.Node): Draft | undefined {
  const parent = node.parent;
  if (!parent) return undefined;
  const literal = ts.isObjectLiteralExpression(parent);
  if (
    !(literal
      ? ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)
      : ts.isTypeLiteralNode(parent) &&
        (ts.isPropertySignature(node) || ts.isMethodSignature(node))) ||
    anchorOf(node)
  )
    return undefined;
  const names: string[] = [];
  let member = node;
  let object = parent;
  let holder: ts.Node;
  for (;;) {
    const name = (member as ts.NamedDeclaration).name as ts.PropertyName;
    if (
      ts.isComputedPropertyName(name) &&
      !ts.isStringLiteralLike(name.expression) &&
      !ts.isNumericLiteral(name.expression)
    )
      return undefined;
    names.unshift(memberName(name));
    let value = literal ? outerExpression(object) : object;
    holder = value.parent;
    // A type literal inside a composite type (C-41): its place in it.
    while (!literal) {
      const segment = typeSegment(holder, value);
      if (segment === undefined) break;
      if (segment) names.unshift(segment);
      value = holder;
      holder = holder.parent;
    }
    while (literal) {
      const branch =
        ts.isConditionalExpression(holder) && value !== holder.condition
          ? scopeKey(holder, [
              holder.condition.getText(),
              value === holder.whenTrue,
            ])
          : ts.isBinaryExpression(holder) &&
              (holder.operatorToken.kind ===
                ts.SyntaxKind.QuestionQuestionToken ||
                holder.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                holder.operatorToken.kind ===
                  ts.SyntaxKind.AmpersandAmpersandToken)
            ? scopeKey(holder, [
                holder.operatorToken.kind,
                value === holder.left,
                (value === holder.left ? holder.right : holder.left).kind,
              ])
            : undefined;
      if (!branch) break;
      names.unshift(`[branch:${branch}]`);
      value = outerExpression(holder);
      holder = value.parent;
    }
    if (
      (ts.isPropertyAssignment(holder) &&
        ts.isObjectLiteralExpression(holder.parent)) ||
      (ts.isPropertySignature(holder) && ts.isTypeLiteralNode(holder.parent))
    ) {
      member = holder;
      object = holder.parent;
    } else break;
  }
  let owner = anchorOf(holder);
  let slot = "";
  let inline = false;
  if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
    if (!owner) {
      owner = enclosingAnchor(holder);
      slot = `${scopeOf(holder, owner)}[local].${holder.name.text}.`;
    }
  } else if (literal && ts.isReturnStatement(holder)) {
    const signature = ts.findAncestor(holder, ts.isFunctionLike);
    owner = signature && anchorOf(signature);
    if (owner) slot = `${scopeOf(holder, signature)}[return].`;
  } else if (literal && ts.isArrowFunction(holder)) {
    if (owner) slot = "[return].";
  } else if (
    !literal &&
    !owner &&
    ts.isParameter(holder) &&
    ts.isIdentifier(holder.name)
  ) {
    // The written type of a named parameter of an anchored function (C-41).
    owner = anchorOf(holder.parent);
    slot = `[param:${holder.name.text}].`;
  }
  if (!owner || ts.isSourceFile(owner)) {
    // `typeSegment` refuses a conditional type whose answer can be another.
    if (ts.isConditionalTypeNode(holder) || !isInlineCallable(node))
      return undefined;
    inline = true;
    owner = enclosingAnchor(holder);
    slot = `${scopeOf(holder, owner)}[inline].`;
  }
  const kind = ts.isShorthandPropertyAssignment(node)
    ? "property"
    : kindOf(node);
  const range = { start: node.getStart(), end: node.end };
  return {
    kind,
    name: names.at(-1)!,
    identity: `${ts.isSourceFile(owner) ? "" : identityOf(owner) + "."}${slot}[${literal ? "object" : "type"}].${names.join(".")}`,
    range,
    // A type literal's members are listed after a file's other symbols
    // (C-41), by position: they do not displace symbols listed before.
    // One that no declaration holds is listed after all others.
    data: {
      scoped: true,
      ...(!literal && { typeMember: true }),
      ...(inline && { anonymous: true }),
    },
  };
}
