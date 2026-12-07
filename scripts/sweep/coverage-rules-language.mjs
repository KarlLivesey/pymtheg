// SPDX-License-Identifier: MIT
// Language rules: standard library and prelude names, import and path
// parsing for Go, TypeScript and Rust, and the outcome classification.

import { isBuiltin } from "node:module";
import { posix } from "node:path";

export const standardGo = new Set(`archive bufio bytes cmp compress container context crypto database debug embed encoding errors expvar flag fmt go hash html image index io iter log maps math mime net os path plugin reflect regexp runtime slices sort strconv strings sync syscall testing text time unicode unique unsafe weak`.split(" "));
const standardGoResults = new Map(Object.entries({
  "context.WithCancel": "1:CancelFunc", "context.WithTimeout": "1:CancelFunc", "context.WithDeadline": "1:CancelFunc",
  "context.WithCancelCause": "1:CancelCauseFunc", "context.WithTimeoutCause": "1:CancelFunc", "context.WithDeadlineCause": "1:CancelFunc",
  "os/signal.NotifyContext": "1:CancelFunc",
}));
const standardRust = new Set(["std", "core", "alloc", "proc_macro", "test"]);
export const rustPreludeMacros = new Set(`assert assert_eq assert_ne cfg column compile_error concat dbg debug_assert debug_assert_eq debug_assert_ne eprint eprintln env file format format_args include include_bytes include_str line matches module_path option_env panic print println stringify todo unimplemented unreachable vec write writeln`.split(" "));
export const rustPreludeTypes = new Set(`bool char str f32 f64 i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize Box Clone Copy Default DoubleEndedIterator Drop Eq ExactSizeIterator Fn FnMut FnOnce From FromIterator Into IntoIterator Iterator Option Ord PartialEq PartialOrd Result Send Sized String Sync ToOwned ToString TryFrom TryInto Unpin Vec`.split(" "));
const standardJs = new Set(`Array ArrayBuffer BigInt Boolean DataView Date Error EvalError FinalizationRegistry Function Infinity Intl JSON Map Math NaN Number Object Promise Proxy RangeError ReferenceError Reflect RegExp Set SharedArrayBuffer String Symbol SyntaxError TypeError URIError WeakMap WeakRef WeakSet clearInterval clearTimeout console decodeURI decodeURIComponent encodeURI encodeURIComponent isFinite isNaN parseFloat parseInt queueMicrotask setInterval setTimeout structuredClone undefined Awaited ConstructorParameters Exclude Extract InstanceType NonNullable Omit Parameters Partial Pick PromiseLike Readonly ReadonlyArray Record Required ReturnType ThisParameterType ThisType`.split(" "));
const assertionPackages = new Set(["chai", "vitest", "@vitest/expect", "@jest/expect", "expect"]);

export const packageName = (value) => /^(@[^/]+\/[^/]+|[^/@][^/]*)/.exec(value)?.[1];
export const workspaceEntryMissing = (reason) =>
  reason === "workspace-entry-unavailable" || reason === "workspace-build-output-missing";
export const underlyingReason = (data) => data.reasonWithoutConfig ?? data.reason;

const canonicalCrate = (value) => value?.replaceAll("-", "_");

export function goImport(path, project, file) {
  if (!path || path === "C" || path === ".") return "unclassified";
  if (path.startsWith(".")) return "inside";
  const destinations = project.goDestinations(file, path);
  if (project.vendoredGo.has(path) || destinations.directories.length && !destinations.outside) return "inside";
  if (destinations.directories.length || project.goModules.some((root) => path === root || path.startsWith(`${root}/`))) return "unclassified";
  const first = path.split("/")[0];
  if (standardGo.has(first) || project.goExternal(file, path)) return "outside";
  return "unclassified";
}

export function goPath(link, imports) {
  if (link.kind === "imports") return link.data?.path ?? link.targetName;
  const expr = link.data?.expr;
  const base = expr?.k === "inst" ? expr.x : expr;
  const alias = base?.k === "sel" && base.x?.k === "name" ? base.x.n : undefined;
  return alias ? imports.get(alias) : undefined;
}

function goValueOrigin(desc, evidence, link, project) {
  if (desc?.k === "val" && desc.t?.q) {
    const path = evidence.goImports.get(desc.t.q);
    return path && goImport(path, project, link.file) === "outside" ? { path, type: desc.t.n } : null;
  }
  if (desc?.k !== "call") return null;
  const f = desc.f;
  if (f?.k === "sel" && f.x?.k === "name") {
    const path = evidence.goImports.get(f.x.n);
    const [slot, type] = standardGoResults.get(`${path}.${f.n}`)?.split(":") ?? [];
    if (type && desc.i === Number(slot) && goImport(path, project, link.file) === "outside") {
      return { path: path === "os/signal" ? "context" : path, type };
    }
  }
  return evidence.goReturned?.(desc) ?? null;
}

export function goImports(links) {
  const aliases = new Map();
  for (const link of links) {
    const path = link.data?.path ?? link.targetName;
    const alias = link.data?.alias ?? path.split("/").at(-1);
    if (!/^\w+$/.test(alias) || alias === "_" || /^v\d+$/.test(alias) && !link.data?.alias) continue;
    aliases.set(alias, aliases.has(alias) && aliases.get(alias) !== path ? null : path);
  }
  return aliases;
}

export function tsBindings(ts, file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = new Map();
  const imports = new Map();
  const importMembers = new Map();
  const specifiers = [];
  const propertyRoots = new Map();
  const literalProperties = new Set();
  let unsafe = false;
  const rememberSpecifier = (node, value) => {
    if (value) specifiers.push({ start: node.getStart(source), end: node.end, value });
  };
  const bind = (name, specifier, member, declaration = name) => {
    if (!name) return;
    if (ts.isIdentifier(name)) {
      names.set(name.text, (names.get(name.text) ?? 0) + 1);
      if (specifier) {
        imports.set(name.text, specifier);
        if (member !== undefined) importMembers.set(name.text, { specifier, member, start: declaration.getStart(source) });
      }
    } else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
      for (const item of name.elements) if (ts.isBindingElement(item)) bind(item.name, specifier);
    }
  };
  const visit = (node) => {
    if (ts.isWithStatement(node) || ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "eval") unsafe = true;
    if (ts.isPropertyAccessExpression(node)) {
      const offset = node.name.getStart(source);
      let receiver = node.expression;
      while (ts.isParenthesizedExpression(receiver)) receiver = receiver.expression;
      if (ts.isArrayLiteralExpression(receiver) || ts.isStringLiteralLike(receiver) || ts.isRegularExpressionLiteral(receiver) || ts.isNumericLiteral(receiver)) literalProperties.add(offset);
      while (ts.isPropertyAccessExpression(receiver) || ts.isCallExpression(receiver) || ts.isParenthesizedExpression(receiver)) receiver = receiver.expression;
      if (ts.isIdentifier(receiver)) propertyRoots.set(offset, receiver.text);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const { importClause: clause, moduleSpecifier } = node;
      const specifier = node.parent === source ? moduleSpecifier.text : undefined;
      rememberSpecifier(node, specifier);
      bind(clause?.name, specifier, "default");
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) bind(bindings.name, specifier, "*", bindings);
      else for (const element of bindings?.elements ?? []) {
        bind(element.name, specifier, (element.propertyName ?? element.name).text, element);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      const ref = node.moduleReference;
      const specifier = node.parent === source && ts.isExternalModuleReference(ref) && ref.expression && ts.isStringLiteralLike(ref.expression) ? ref.expression.text : undefined;
      rememberSpecifier(node, specifier);
      bind(node.name, specifier, "*", node.name);
    } else if (ts.isExportDeclaration(node) && node.parent === source && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      rememberSpecifier(node, node.moduleSpecifier.text);
    } else if (ts.isVariableDeclaration(node)) {
      const call = node.initializer;
      const literal = node.parent?.parent?.parent === source && (node.parent.flags & ts.NodeFlags.Const) &&
        call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) &&
        call.expression.text === "require" && call.arguments.length === 1 && ts.isStringLiteralLike(call.arguments[0]) ? call.arguments[0] : undefined;
      // Require bindings enter through an actual graph import, checked by caller.
      bind(node.name, literal?.text, "*", literal);
    } else if (ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) || ts.isClassExpression(node) || ts.isEnumDeclaration(node) ||
        ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeParameterDeclaration(node) ||
        ts.isModuleDeclaration(node)) bind(node.name);
  };
  // Pre-order with an explicit stack: deeply nested generated files overflow recursion.
  const stack = [source];
  while (stack.length) {
    const node = stack.pop();
    visit(node);
    const children = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
  return { source, unsafe, names, specifiers, propertyRoots, literalProperties,
    importMembers: unsafe ? new Map() : new Map([...importMembers].filter(([name]) => names.get(name) === 1)),
    imports: unsafe ? new Map() : new Map([...imports].filter(([name]) => names.get(name) === 1)) };
}

const tsHead = (target) => /^(?:new\s+)?([\w$]+)(?:\??\.[\w$]+)?$/.exec(target)?.[1];
export const tsGlobalHead = (target) => /^(?:new\s+)?([\w$]+)(?:\??\.[\w$]+)*$/.exec(target)?.[1];

export function tsSpecifier(link, evidence) {
  if (typeof link.data?.specifier === "string") return link.data.specifier;
  if (link.kind === "imports" || link.kind === "exports") {
    const declared = evidence.tsSpecifierAt?.(link.range?.start);
    if (declared) return declared;
  }
  // A direct import or member has a lexical base. After a call, the named assertion
  // APIs below supply enough origin evidence for their fluent result.
  const name = tsHead(link.targetName);
  if (name) return evidence.tsImports().get(name);
  const root = evidence.tsPropertyRoot?.(link.range?.start);
  const specifier = root && evidence.tsImports().get(root);
  if (specifier && assertionPackages.has(packageName(specifier))) return specifier;
  return undefined;
}

export function tsPath(path, project, file) {
  if (!path || /^\s|\s$/.test(path)) return "unclassified";
  if (path.startsWith("node:") && isBuiltin(path)) return "outside";
  if (/^\.\.?(?:\/|$)/.test(path) && /^\.\.(?:\/|$)/.test(posix.normalize(posix.join(posix.dirname(file), path)))) return "outside";
  if (/^\.{1,2}(?:\/|$)|^[#/]/.test(path)) return "inside";
  const pkg = packageName(path);
  if (!pkg) return "unclassified";
  const location = project.tsLocation?.(file, pkg);
  if (location === "inside") return "inside";
  if (project.tsPackages.has(pkg)) return location ? "unclassified" : "inside";
  if (project.tsAliases.some((match) => match.test(path))) return "unclassified";
  if (location) return location;
  if (isBuiltin(path) || !project.tsArchiveUnknown && project.tsExternal.has(pkg)) return "outside";
  return "unclassified";
}

function rustPath(link, evidence) {
  if (link.kind === "imports" || link.data?.externCrate) {
    if (link.data?.externCrate || /^(?:::|(?:crate|self|super)::)/.test(link.targetName)) return link.targetName;
    if (link.data?.scope) return undefined;
    const root = /^\w+/.exec(link.targetName)?.[0];
    return evidence.rustImports.has(root) ? evidence.rustImports.get(root) ?? undefined : link.targetName;
  }
  if (link.kind === "calls" && link.data?.method) return undefined;
  if (!["calls", "types", "values", "macros"].includes(link.kind)) return undefined;
  const target = link.data?.pathSyntax ?? link.targetName;
  const prefix = /^(?:::)?([\w]+)(?=::|$)/.exec(target)?.[1];
  if (!prefix) return undefined;
  if (link.data?.blocked || link.data?.stdFallbackBlocked || link.data?.stdFallbackConditional) return undefined;
  if (evidence.rustImports.has(prefix)) return evidence.rustImports.get(prefix) ?? undefined;
  return target.includes("::") ? target : undefined;
}

export function rustImports(links) {
  const aliases = new Map();
  for (const link of links) {
    if (link.data?.scope || link.data?.conditions?.length || link.data?.glob) continue;
    const alias = link.data?.alias;
    if (alias) aliases.set(alias, aliases.has(alias) ? null : link.targetName);
  }
  return aliases;
}

export function rustDisposition(path, project, file) {
  const name = /^(?:::)?([\w]+)(?=::|$)/.exec(path ?? "")?.[1];
  if (!name) return "unclassified";
  if (["self", "Self", "super", "crate"].includes(name)) return "inside";
  const bindings = project.rustBindings(file, name);
  if (bindings === "inside" || bindings === "unclassified") return bindings;
  if (project.rustLocal.has(canonicalCrate(name))) return "unclassified";
  if (standardRust.has(name) || bindings === "outside") return "outside";
  return "unclassified";
}

export function classify(link, evidence, project) {
  if (link.resolution === "library") return "outside";
  if (link.resolution !== "unresolved") return "eligible";
  const { module } = link;
  const data = link.data ?? {};
  if (data.cause) return "inside";
  if (module === "go") {
    if (data.builtin === true) return "outside";
    const path = goPath(link, evidence.goImports);
    if (path) return goImport(path, project, link.file);
    const expr = data.expr?.k === "inst" ? data.expr.x : data.expr;
    const origin = goValueOrigin(expr, evidence, link, project);
    if (origin?.path === "context" && ["CancelFunc", "CancelCauseFunc"].includes(origin.type)) return "outside";
  }
  if (module === "typescript") {
    if (workspaceEntryMissing(underlyingReason(data))) return "inside";
    if (["workspace-manifest-unreadable", "deno-import-unverified"].includes(underlyingReason(data))) return "unclassified";
    const path = tsSpecifier(link, evidence);
    if (path && (link.data?.specifier || evidence.tsSpecifiers.has(path))) return tsPath(path, project, link.file);
    if (data.reference === "lib") return "outside";
    if (data.reference === "types" && tsPath(`@types/${link.targetName}`, project, link.file) === "outside") return "outside";
    const head = tsGlobalHead(link.targetName);
    if (standardJs.has(head) && evidence.tsGlobal?.(head) || evidence.tsLiteral?.(link.range?.start)) return "outside";
  }
  if (module === "rust") {
    if (link.kind === "modules") return "inside";
    const path = rustPath(link, evidence);
    if (path) return rustDisposition(path, project, link.file);
    const names = link.kind === "macros" ? rustPreludeMacros : link.kind === "types" ? rustPreludeTypes : null;
    if (names?.has(link.targetName) && !data.blocked && !data.stdFallbackBlocked && !data.stdFallbackConditional &&
        !evidence.rustImports.has(link.targetName) && project.rustPrelude?.(link.targetName, link.kind)) return "outside";
  }
  if (["local", "invalid-code", "unresolved-alias", "target-unavailable"].includes(data.reason) ||
      data.uncertainty?.split("; ").includes("invalid-code")) return "inside";
  return "unclassified";
}
