# Changes

## 0.2.0-trial.1 (pre-release)

A trial build ahead of 0.2.0. Install it with `npx pymtheg@next`; plain
`npx pymtheg` stays on 0.1.0.

**Code graph.** Links are now either resolved (one target, or several when
the source allows several, such as dynamic dispatch) or unresolved with a
reason. Go, Rust and TypeScript link to standard-library and dependency
symbols, record doc comments as declaration notes, and respect `.gitignore`
and a `graph.exclude` setting. `graph path` prints the route. MCP
`code_graph` with `explore` returns source, callers, callees and routes in
one call. Rust can use the installed toolchain (`rust-analyzer`) for a trusted
checkout; `doctor` says whether it will run.

**Studio code graph.** Studio shows the last index one level at a time:
folders, files, then declarations, with link counts, notes and source. It
can also show a plan over the graph (planned against built), add planned
items and connections, and show drift.

**Plan versions.** Plan work in named versions (`pymtheg plan`, MCP
`plan_versions`, Studio Architecture → Plan versions). Items are planned,
dropped or carried; `built` is computed from their code links; drift
compares planned connections with the graph. Records can take code kinds
(module, type, interface, function, …).

**Requirement links.** Relink a link to a renamed symbol in one call. Go and
Rust links compare syntax-tree tokens, so formatting and comment edits stay
`ok`. A symbol moved out of a file that remains is followed.

**Dependency downloads.** `init` and `graph index` name the declared
packages that are not downloaded, with the project's own command, and ask
per language: run it in the project, download into a shared cache outside
the project (Rust, Go), or download nothing. A capital letter keeps the
answer (`doctor` shows it). They say plainly when the package manager is
not installed.

**Coverage and speed.** Share of links resolved to a target or a named
library symbol, on the 60 pinned public repositories: Go 74% → 95%,
TypeScript 48% → 88% (with installed dependencies), Rust 33% → 50% (66% with
the toolchain). A one-file edit re-indexes in proportion to the edit.
Indexing streams results a file at a time, so memory stays flat as a
project grows, and progress is shown per phase. Checks have no time limit
unless you set one.

**Known limits.** This is a pre-release: the 0.2.0 goal of 90% overall is
not met yet, and Rust is furthest from it. Rust macros are not expanded
without the toolchain route. Very large checkouts (for example the
TypeScript compiler's own repository) can take over an hour to index.
Studio does not index; run `pymtheg graph index` first.
