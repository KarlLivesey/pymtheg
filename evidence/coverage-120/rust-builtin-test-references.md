# Trusted Rust references in builtin tests

The trusted route already recognizes a function with a lone written
`#[test]` when the attribute and function definition have exact SCIP
anchors. The builtin supplies the harness entry and keeps the function
body's written references. The same body evidence now applies to type,
value, pattern and macro-head sites. Each site still needs a unique
ordinary join, and the target still passes the existing decision gates.
The Rust graph module version is 73.

## Native control

On the pinned development server, Cargo, rustc and rust-analyzer 1.98.1
checked this body in a direct builtin test, in a function excluded by
`#[cfg(any())]`, and in a nested block excluded by the same predicate.
The declarations were a type alias, a constant, a tuple struct and a
local `macro_rules!` macro. The body uses each at a distinct site.

```rust
let a: Alias = VALUE;
let Shape(b) = Shape(a);
test_marker!();
assert_eq!(b, 7);
```

The offline native harness ran the direct and nested-block tests. The
inactive function was absent from the harness. The normal trusted graph
command reported `used` on the cold and warm passes with Node 24.21.0
and the default 4,496,293,888-byte heap. The warm pass used its cache.

| Written site | Direct builtin test | Inactive function | Inactive block |
| --- | --- | --- | --- |
| `Alias` type | Identified | Impossible cfg | Impossible cfg |
| `VALUE` value | Identified | Impossible cfg | Impossible cfg |
| `Shape` pattern | Identified | Impossible cfg | Impossible cfg |
| `test_marker!` invocation | Identified | Impossible cfg | Impossible cfg |

The focused automated control also uses stacked and enclosing attribute
macros, a shadowing attribute, a missing SCIP function definition, and a
call in macro input. It keeps the existing guard for the affected sites.

On product commit `1b2585c7576afbaccd1ed243e54086cc52b893ef`, all 117
Rust toolchain and integrity checks passed. All 42 re-index equality
checks passed. Both runs used Node 24.21.0 on the pinned development
server and reported zero skipped tests.
