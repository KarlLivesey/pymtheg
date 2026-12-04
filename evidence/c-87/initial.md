# Rust analysis-worker profiles on three timed-out pins

The 40-pin Rust replay reached its cold wall limit on Arrow, Bevy and
Polars. Each last reported the Rust analysis stage. The fixed pins are
`5e2595ea`, `ce95f3ce` and `3894d7fa`, respectively.
[Original attempts](../c-68/prefetched-replay.json)

An instrumented scratch copy of preview `2e0e1859` sampled the
production source-only Rust analysis worker after its online event
on Node 24.21.0. Each input was exported from its original, verified
Git commit into a new folder. The first try reached a 180-second
diagnostic limit during parse on all three. A second try allowed 420
seconds to reach the analysis worker. It saved the profile after 12
seconds of sampling and stopped the CLI with SIGINT. All three returned
exit 130. The scratch code and raw profiles are kept outside Git.

| Pin | Samples | Observed interval | Inclusive `find` | Inclusive `resolveUse` |
| --- | ---: | ---: | ---: | ---: |
| Arrow | 10,972 | 12,671 ms | 6,066 ms | 5,893 ms |
| Bevy | 11,210 | 12,747 ms | 4,136 ms | 4,026 ms |
| Polars | 11,097 | 12,768 ms | 5,311 ms | 5,281 ms |

The table aggregates sampled stack time by function. Stack intervals
can overlap. Node's profile output used non-JSON escapes in some frame
names. The summary treated those backslashes as literal before parsing,
then counted samples and time deltas. No attempt completed an index.

For Arrow, `standardUnsafe` and `importedStandardName` appeared on
stacks covering 6,083 and 6,039 ms, respectively. The initial
standard macro classification runs before `lookupFactsFinal` enables
the trace-keyed memo for incomplete or stack-sensitive lookups.
This points to a specific stage to count. The profiles do not show
that the same stage caused every wall-limit outcome, or that a result
from an earlier lookup remains valid as macro facts change.
