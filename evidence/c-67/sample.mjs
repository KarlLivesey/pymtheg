// A seeded sample of changed links (not data-only), one JSON-lines file per pin.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const [changed, out, size = "40", seed = "6701"] = process.argv.slice(2);
let a = Number(seed);
const random = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const L = readFileSync(changed, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse)
  .filter((l) => !l.change && JSON.stringify([l.main[1], l.main[2], l.main[3]]) !== JSON.stringify([l.head[1], l.head[2], l.head[3]]));
for (let i = L.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [L[i], L[j]] = [L[j], L[i]]; }
const pick = L.slice(0, Number(size));
mkdirSync(out, { recursive: true });
const by = new Map();
for (const l of pick) { if (!by.has(l.pin)) by.set(l.pin, []); by.get(l.pin).push(JSON.stringify(l)); }
for (const [pin, rows] of by) writeFileSync(`${out}/${pin.replace("/", "_")}.jsonl`, rows.join("\n") + "\n");
console.log(JSON.stringify({ population: L.length, sample: pick.length, pins: [...by.keys()] }));
