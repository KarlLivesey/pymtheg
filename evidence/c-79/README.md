# C-79 lookup experiment

The bounded FIFO variant is not accepted. It matches the focused fixture,
but the real pin remains unresolved. No production source is changed.

The authoritative pin is `4a563ad698b2c20ff848515821023d2265a788d0`.
The initial ledger is preserved in `initial.md`. Main `35c8a2b2` is incorporated;
its source resolver is identical to the reference `379ea73f`.

## Hypothesis

The four-entry per-key limit evicts stack-sensitive answers before repeated
searches can reuse them. `candidate.patch.gz` replaces it with a FIFO budget of
16,384 total entries. The old bound allowed up to 65,536 entries. The patch
keeps the exact trace matcher and result records; it changes only eviction.

The fixture contains overlapping parent globs in eight modules. Reference
work was 317,049 `find` calls per cold resolution, versus 33,927 with the
candidate. The six-module control was 6,955 versus 4,575.

`equivalence.mjs` compares every stored source record, symbol and link, including
order, all uncertainty records and candidates. Both ordinary and reversed
decision order pass, as do no-edit and edited snapshots. These are fixture
results, not proof for the real corpus.

## Remaining gap

The Rustix probe demonstrates continuing enumeration of ancestor-sensitive
states. At one million calls, the reference had computed 96,936 lookups and the
candidate 96,740; at two million, 173,858 versus 173,664. Each continues
to add about 76,920 actual computations per million calls. This is the same
context enumeration, with only about 194 computations saved after setup.
The 600-second instrumented diagnostic ended at `0/460`, exit 124, after
3.4 million logged calls. It is not an ordinary benchmark result.

The experiment has not shown a bound on this work. Increasing the
cache again would not establish that bound. A subsequent attempt needs to
understand which state distinctions can be removed without changing cycle
cuts, scope-read traces, import-expansion limits or uncertainty records.

All work used the pinned server. Machine paths are excluded. The scratch
package-scope error is recorded as a test setup failure, not a regression.

Validation finished with 1,342 passes and 10 failures. The unchanged reference
reproduced the nine recall tests and the cache fixture failure. These are
reported failures, not a green run. The short Rustix allowance is diagnostic;
the counters show essentially the same contextual enumeration. No 60-minute
acceptance run was justified.

## Lookups in the repeated cycle

A follow-up source-only probe counted active-cycle returns by spelling,
namespace and active depth in `src/fs/mod.rs`. At three million total
calls, this file accounted for 2,958,131. The busiest type lookups at
active depth 53 were `abs`, `at`, `constants` and `xattr`, each with about
82,107 cycle returns. Each names a module used as the base of a glob
re-export in the same file. The probe reached its 110-second diagnostic
allowance before Rust analysis returned. This isolates the repeated
glob-base work for a future semantic fixture.
