# Rustix source lookup profile

The fixed Rustix pin `4a563ad698b2c20ff848515821023d2265a788d0`
reached the 60-minute allowance while analyzing Rust source in both the
frozen baseline and the prefetched toolchain replay. The source-only
diagnostic used the integrated Go and selected-manifest build `15cba4e4`
on the pinned dev server, at Node 24.21.0's default heap. It fetched the
exact pin with no submodules and used a fresh graph store.

A scratch copy of the compiled worker launcher used
`Worker.startCpuProfile()` after the Rust analysis worker reported
`online`. The 12.11-second sample had `find` on the stack for 10.09 s,
including 4.95 s attributed to `find` itself. `resolveUse` appeared on
the stack for 9.58 s, including 1.26 s attributed to that function itself.
The diagnostic was stopped at its 210-second allowance while reporting
`graph analyze rust: 0/460`, with peak RSS 1,160,972 KiB.

A separate fresh graph used a scratch copy of the compiled resolver with
counters at `find` entry, memo returns, active-cycle returns, and
`lookupPath` computation. At eight million calls it recorded:

| Event | Count |
| --- | ---: |
| Calls with `src/fs/mod.rs` as lookup location | 7,958,131 |
| Active-cycle returns | 6,982,330 |
| Context-checked memo returns | 370,833 |
| Context-free memo returns | 11,438 |
| Calls to compute a lookup path | 635,398 |

The counters report at call entry, so a snapshot may precede the branch
taken by the latest call. `src/fs/mod.rs` contains conditional filesystem
modules and a series of glob re-exports. The high fraction of repeated
cycle returns makes this tree a candidate for a small reproduction of the
resolver's contextual memo behaviour. The diagnostic has no score. Any
change needs to preserve the cycle and depth conditions, configuration
filtering, binding precedence and the full candidate and uncertainty data.
