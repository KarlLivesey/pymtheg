# TS-SPLIT-INFERRED: one inferred program per package and import closure

TypeScript module version 98.

## Why

Files that no tsconfig or jsconfig includes all went into one inferred program.
On large repositories that program was the whole project, so analysis memory and
time grew with the project rather than with any one unit. microsoft/TypeScript
(25.5k loose files), swc (46.8k) and this repository's own checkout did not finish
a cold index in 60 minutes.

## The change

- **Split.** Loose files are split the way an editor's inferred projects are:
  - by nearest `package.json` directory;
  - then by import-closure component: imports, `require`, dynamic `import()`
    and `/// <reference path>`, read with the compiler's import scanner and
    resolved with the inferred options (`project-inferred.ts`).

  Each part is its own program, named `(inferred) <first file>` in `loadedBy`.
  A loose file no longer sees globals that an unrelated loose file declares. It
  no longer carries `no-unseen-declarations` for a failed file it never
  imports. This matches the compiler and the editor (T5b ruling).
- **Shared library files.** Consecutive inferred programs share the parsed
  library files. Every other program still parses its own copy (C-69).
  Re-parsing them cost about 330 ms per program.
- **Object-producer reads.** A read that finds nothing without a depth or
  cycle cut is remembered. Before, every lookup re-read each unknown
  write target in the program, which made a large program's analysis
  quadratic.

Evidence: [evidence/ts-split-inferred](../../evidence/ts-split-inferred/README.md).
