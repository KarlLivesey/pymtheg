// node heappaths.mjs SNAPSHOT: every TypeScript program object in a heap
// snapshot (an object with getTypeChecker and getSourceFiles) and the
// shortest path of strong edges from the snapshot's root to it: what keeps
// each program alive.
import { openSync, readSync } from "node:fs";

const [path, depthArg] = process.argv.slice(2);
const DEPTH = Number(depthArg ?? 12);
const fd = openSync(path, "r");
const CHUNK = 1 << 24;
const buffer = Buffer.alloc(CHUNK);
let text = "";
let position = 0;
let at = 0;
const more = () => {
  const read = readSync(fd, buffer, 0, CHUNK, position);
  if (!read) return false;
  position += read;
  text = text.slice(at) + buffer.toString("latin1", 0, read);
  at = 0;
  return true;
};
function seek(marker) {
  for (;;) {
    const found = text.indexOf(marker, at);
    if (found >= 0) {
      at = found + marker.length;
      return;
    }
    at = Math.max(at, text.length - marker.length);
    if (!more()) throw Error("no " + marker);
  }
}
function integers(each) {
  for (;;) {
    let i = at;
    let number = -1;
    for (; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c >= 48 && c <= 57)
        number = (number < 0 ? 0 : number * 10) + (c - 48);
      else {
        if (number >= 0) {
          each(number);
          number = -1;
        }
        if (c === 93) {
          at = i + 1;
          return;
        }
      }
    }
    let back = text.length;
    while (
      back > at &&
      text.charCodeAt(back - 1) >= 48 &&
      text.charCodeAt(back - 1) <= 57
    )
      back--;
    at = back;
    if (!more()) return;
  }
}
more();
const head = text.slice(0, 1 << 20);
// Pass 1: the string table (at the end of the file), so that holders can be
// told apart by name while the edges are read.
const headText = text;
seek('"strings":[');
const strings = [];
for (;;) {
  let start = text.indexOf('"', at);
  while (start < 0) {
    at = text.length;
    if (!more()) break;
    start = text.indexOf('"', at);
  }
  if (start < 0) break;
  let end = start + 1;
  let stop = false;
  for (;;) {
    if (end >= text.length) {
      const offset = end - at;
      const s0 = start - at;
      if (!more()) {
        stop = true;
        break;
      }
      end = at + offset;
      start = at + s0;
      continue;
    }
    const c = text.charCodeAt(end);
    if (c === 92) end += 2;
    else if (c === 34) break;
    else end++;
  }
  if (stop) break;
  strings.push(end - start < 120 ? text.slice(start + 1, end) : "<long>");
  at = end + 1;
  let k = at;
  while (
    k < text.length &&
    (text[k] === "," || text[k] === "\n" || text[k] === " ")
  )
    k++;
  if (text[k] === "]") break;
}
position = 0;
text = "";
at = 0;
more();
const AST = new Set([
  "NodeObject",
  "IdentifierObject",
  "TokenObject",
  "SourceFileObject",
  "SymbolObject",
]);

const list = (name) =>
  JSON.parse("[" + new RegExp(`"${name}":\\[([^\\]]*)\\]`).exec(head)[1] + "]");
const nodeFields = list("node_fields");
const edgeFields = list("edge_fields");
const nodeTypes = JSON.parse(
  "[" + /"node_types":\[\[([^\]]*)\]/.exec(head)[1] + "]",
);
const edgeTypes = JSON.parse(
  "[" + /"edge_types":\[\[([^\]]*)\]/.exec(head)[1] + "]",
);
const count = Number(/"node_count":(\d+)/.exec(head)[1]);
const F = nodeFields.length;
const E = edgeFields.length;
const I = nodeFields.indexOf("id");
const name = new Int32Array(count);
const edges = new Int32Array(count);
const ids = new Float64Array(count);
const T = nodeFields.indexOf("type");
const N = nodeFields.indexOf("name");
const C = nodeFields.indexOf("edge_count");
const S = nodeFields.indexOf("self_size");
const size = new Float64Array(count);
const typeOf = new Uint8Array(count);
seek('"nodes":[');
let field = 0;
let node = 0;
integers((n) => {
  if (field === T) typeOf[node] = n;
  else if (field === N) name[node] = n;
  else if (field === C) edges[node] = n;
  else if (field === I) ids[node] = n;
  else if (field === S) size[node] = n;
  if (++field === F) {
    field = 0;
    node++;
  }
});
let total = 0;
for (let n = 0; n < count; n++) total += edges[n];
// Reverse edges in CSR form: for each target, its (holder, type, name).
const incoming = new Int32Array(count + 1);
const eFrom = new Int32Array(total);
const eType = new Uint8Array(total);
const eName = new Int32Array(total);
const eTo = new Int32Array(total);
seek('"edges":[');
let from = 0;
let left = edges[0];
let k = 0;
const edge = new Array(E);
field = 0;
integers((n) => {
  edge[field] = n;
  if (++field < E) return;
  field = 0;
  while (left === 0 && from < count - 1) left = edges[++from];
  left--;
  eFrom[k] = from;
  eType[k] = edge[0];
  eName[k] = edge[1];
  eTo[k] = edge[2] / F;
  incoming[eTo[k] + 1]++;
  k++;
});
for (let n = 0; n < count; n++) incoming[n + 1] += incoming[n];
const order = new Int32Array(total);
const fill = incoming.slice(0, count);
for (let e = 0; e < total; e++) order[fill[eTo[e]]++] = e;
// Forward edges: node n's edges are first[n] .. first[n + 1] in file order.
const first = new Int32Array(count + 1);
for (let n = 0; n < count; n++) first[n + 1] = first[n] + edges[n];
const PROPERTY = edgeTypes.indexOf("property");
const INTERNAL = edgeTypes.indexOf("internal");
const out = (n, label) => {
  for (let e = first[n]; e < first[n + 1]; e++)
    if ((eType[e] === PROPERTY || eType[e] === INTERNAL) && strings[eName[e]] === label)
      return eTo[e];
  return -1;
};
const into = (n, label, holder) => {
  for (let i = incoming[n]; i < incoming[n + 1]; i++) {
    const e = order[i];
    if (eType[e] === PROPERTY && strings[eName[e]] === label && (!holder || strings[name[eFrom[e]]] === holder))
      return eFrom[e];
  }
  return -1;
};
const WEAK = edgeTypes.indexOf("weak");
const SHORTCUT = edgeTypes.indexOf("shortcut");
const ELEMENT = edgeTypes.indexOf("element");
const HIDDEN = edgeTypes.indexOf("hidden");
const label = (e) =>
  eType[e] === ELEMENT || eType[e] === HIDDEN ? `[${eName[e]}]` : (strings[eName[e]] ?? "?");
const programs = [];
for (let n = 0; n < count; n++)
  if (strings[name[n]] === "Object" && out(n, "getTypeChecker") >= 0 && out(n, "getSourceFiles") >= 0)
    programs.push(n);
console.log(`programs: ${programs.length}`);
// Breadth-first from the synthetic root (node 0) over strong forward edges.
const parentEdge = new Int32Array(count).fill(-1);
const reached = new Uint8Array(count);
reached[0] = 1;
let queue = [0];
while (queue.length) {
  const next = [];
  for (const n of queue)
    for (let e = first[n]; e < first[n + 1]; e++) {
      if (eType[e] === WEAK || eType[e] === SHORTCUT) continue;
      const to = eTo[e];
      if (reached[to]) continue;
      reached[to] = 1;
      parentEdge[to] = e;
      next.push(to);
    }
  queue = next;
}
for (const program of programs) {
  const path = [];
  for (let n = program; n !== 0 && parentEdge[n] >= 0; n = eFrom[parentEdge[n]]) {
    const e = parentEdge[n];
    path.push(`${strings[name[eFrom[e]]]?.slice(0, 50)} @${ids[eFrom[e]]} -${label(e)}->`);
  }
  console.log(`\nprogram @${ids[program]}: ${reached[program] ? path.length + " hops" : "unreached"}`);
  for (const step of path.reverse()) console.log("  " + step);
}
