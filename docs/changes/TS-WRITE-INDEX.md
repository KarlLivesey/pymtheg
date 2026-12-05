# TS-WRITE-INDEX: per-file indexes and a lookup budget for large bundles

The TypeScript module version changes with its source hash.

## Why

After TS-SPLIT-INFERRED, swc still did not finish. Its checked-in minified
bundles, such as `three.js` (1.2 MB) and `typescript.js` (8 and 11 MB), are
each a one-file program. Three parts of the analysis were quadratic in file
size.

## The change

- **Write index** (`object-producers-writes.ts`). `mayWrite` read every write
  target of a key, and every open write, on each call. Targets whose read has
  settled are now indexed by the objects they may be. Only unsettled targets
  are read, in program order. The answers, the reads and the cuts are the
  same as before.
- **Identifier index** (`identifier-index.ts`). Four receiver-walk steps
  walked the whole file for each name they looked up. They now read that
  name's identifiers, in the same order, from an index built once per file.
- **Lookup read budget.** A read cut by the depth limit or a cycle is read
  again on every visit. On `three.js`, three lookups passed 100 million
  reads. A lookup now stops after `MAX_LOOKUP_READS` (10 million reads, an
  operation count). Its link is unresolved with reason `analysis-budget`. The
  largest finished lookup measured on ordinary projects is 638,618 reads.

Evidence: [evidence/ts-write-index](../../evidence/ts-write-index/README.md).
