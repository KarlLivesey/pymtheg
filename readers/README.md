# Source readers

`go/` is a reader of Go files written in Rust and built to one WebAssembly
file, which the npm package holds. It is being built in steps. So far it gives
what a file declares, which is what is read of a project's dependencies
(`src/graph/languages/go/compiled-reader.ts`). `grammars/go` still reads the
project's own files.

| File                   | What it is                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `src/`                 | The reader. It uses no crates                                                                                       |
| `go-reader.wasm`       | What it builds to                                                                                                   |
| `manifest.json`        | The versions of the tools that built it, and its sha256                                                             |
| `LICENSE-rust-library` | The licences of what the compiler adds: parts of Rust's standard library                                            |
| `build.mjs`            | Builds it and compares with the committed file; `--write` replaces that                                             |
| `compare.mjs`          | Compares it with Go's own packages (`compare/`): which files each refuses, and where the tokens of the others start |

`compare.mjs` reads Go's own source and the short files of
`compare/snippets.mjs`. Go is the judge of both: a new shape is one more entry
there, without an expected answer. What the reader refuses and Go's parser
leaves to the type checker, such as a type used as a value, is listed apart,
and the Go compiler must refuse it.

After a change to `src/`, run `build.mjs --write` and commit the result. The
`Go reader` workflow builds it again and fails when the bytes differ.
