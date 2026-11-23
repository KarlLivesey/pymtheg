// node heapchain.mjs SNAPSHOT [MIN_BYTES] [HOPS]: for array nodes of at least
// MIN_BYTES held as a SymbolObject's `declarations`, the first-retainer chain
// above the symbol (names and edges), counted; and, per hop, how many
// distinct nodes hold those symbols (two checkers' globals give two tables).
import { openSync, readSync } from "node:fs";

const [path, minArg, hopsArg] = process.argv.slice(2);
const MIN = Number(minArg ?? 8192);
const HOPS = Number(hopsArg ?? 8);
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
      if (c >= 48 && c <= 57) number = (number < 0 ? 0 : number * 10) + (c - 48);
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
    while (back > at && text.charCodeAt(back - 1) >= 48 && text.charCodeAt(back - 1) <= 57)
      back--;
    at = back;
    if (!more()) return;
  }
}
more();
const head = text.slice(0, 1 << 20);
const list = (name) =>
  JSON.parse("[" + new RegExp(`"${name}":\\[([^\\]]*)\\]`).exec(head)[1] + "]");
const nodeFields = list("node_fields");
const edgeFields = list("edge_fields");
const nodeTypes = JSON.parse("[" + /"node_types":\[\[([^\]]*)\]/.exec(head)[1] + "]");
const edgeTypes = JSON.parse("[" + /"edge_types":\[\[([^\]]*)\]/.exec(head)[1] + "]");
const count = Number(/"node_count":(\d+)/.exec(head)[1]);
const F = nodeFields.length;
const E = edgeFields.length;
const type = new Uint8Array(count);
const name = new Int32Array(count);
const size = new Float64Array(count);
const edges = new Int32Array(count);
const T = nodeFields.indexOf("type");
const N = nodeFields.indexOf("name");
const S = nodeFields.indexOf("self_size");
const C = nodeFields.indexOf("edge_count");
const ARRAY = nodeTypes.indexOf("array");
const PROPERTY = edgeTypes.indexOf("property");
const INTERNAL = edgeTypes.indexOf("internal");
const ELEMENT = edgeTypes.indexOf("element");
seek('"nodes":[');
let field = 0;
let node = 0;
integers((n) => {
  if (field === T) type[node] = n;
  else if (field === N) name[node] = n;
  else if (field === S) size[node] = n;
  else if (field === C) edges[node] = n;
  if (++field === F) {
    field = 0;
    node++;
  }
});
seek('"edges":[');
const holderOf = new Int32Array(count).fill(-1);
const edgeName = new Int32Array(count).fill(-1);
let from = 0;
let left = edges[0];
const edge = new Array(E);
field = 0;
integers((n) => {
  edge[field] = n;
  if (++field < E) return;
  field = 0;
  while (left === 0 && from < count - 1) left = edges[++from];
  left--;
  const to = edge[2] / F;
  if (holderOf[to] >= 0) return;
  if (edge[0] !== PROPERTY && edge[0] !== INTERNAL && edge[0] !== ELEMENT) return;
  holderOf[to] = from;
  edgeName[to] = edge[0] === ELEMENT ? -2 : edge[1];
});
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
  while (k < text.length && (text[k] === "," || text[k] === "\n" || text[k] === " ")) k++;
  if (text[k] === "]") break;
}
const str = (i) => (i === -2 ? "[]" : (strings[i] ?? "?"));
const chains = new Map();
const perHop = Array.from({ length: HOPS }, () => new Set());
let arrays = 0;
let bytes = 0;
for (let n = 0; n < count; n++) {
  if (type[n] !== ARRAY || size[n] < MIN) continue;
  // backing store <- Array.elements <- SymbolObject.declarations
  const array = holderOf[n];
  if (array < 0 || str(name[array]) !== "Array") continue;
  const symbol = holderOf[array];
  if (symbol < 0 || str(name[symbol]) !== "SymbolObject" || str(edgeName[array]) !== "declarations")
    continue;
  arrays++;
  bytes += size[n];
  const parts = [];
  let cur = symbol;
  for (let hop = 0; hop < HOPS; hop++) {
    const holder = holderOf[cur];
    if (holder < 0) break;
    const edgeLabel = str(edgeName[cur]);
    parts.push(`${/^\d+$/.test(edgeLabel) ? "#" : edgeLabel}<${str(name[holder])}`);
    perHop[hop].add(holder);
    cur = holder;
  }
  const key = parts.join(" ");
  chains.set(key, (chains.get(key) ?? 0) + 1);
}
console.log(`declarations arrays >= ${MIN} bytes: ${arrays}, ${(bytes / 2 ** 20).toFixed(0)} MiB`);
console.log("distinct holders per hop:", perHop.map((s) => s.size).join(" "));
for (const [key, n] of [...chains].sort((a, b) => b[1] - a[1]).slice(0, 15))
  console.log(String(n).padStart(8), key.slice(0, 220));
