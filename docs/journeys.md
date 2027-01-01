# Worked design examples

Use the installed `pymtheg` command or run `npm run build` in a source checkout
and use `./pymtheg` from its root. For the examples in the table, deliberately
bad designs return exit 1 and unsupported checks return exit 2. In Studio,
open the same files, inspect the cited view, edit a buffer, rerun, then save.

| Domain              | Start and inspect                                                                                                                                                                                                                  | Refine and recheck                                                                                                                                                                                                         | Evidence boundary                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Pure algorithm      | `check examples/mvp/algorithm.pym`: Work shows `N * N`, maximum 40,000 comparisons; Findings identifies independent rule copies                                                                                                    | Replace a copied policy body with a call to the authoritative named rule, or reuse that rule at callers; the copy warning disappears without removing intended work                                                        | Annotated comparisons; no universal complexity inference                                                 |
| File-processing CLI | `check examples/mvp/files-buggy.pym`: follow the unclosed error exit and cancellation obligations                                                                                                                                  | `check examples/mvp/files-fixed.pym`: success/error/cancellation settle the owned file; model parse failure before writing adapters                                                                                        | Conservative single-owner resource subset; no actual file IO from specifications                         |
| Background worker   | `simulate examples/mvp/task-protocol.pym --entry retryJob --max-steps 30`: Trace separates submit/perform/lost ack/response/retry                                                                                                  | Select `cautiousJob`: propagate unknown knowledge instead of blindly retrying. Use Verify for exhaustive finite safety                                                                                                     | One shared finite provider, two attempts; no progress proof                                              |
| Checkout/quotation  | `check examples/mvp/checkout.pym`: Work shows 600 calls against budget 500, and payment reconciliation is unresolved. `simulate examples/mvp/checkout-double-charge.pym --entry Checkout --max-steps 12` shows capture uncertainty | Compare `checkout-stock-leak.pym`, `checkout-missing-refund.pym`, then `checkout-fixed.pym`; Trace identifies reservation/capture/cancellation effects. `checkout-late.pym` exposes compensation and late-effect decisions | Explicit finite checkout protocol, not production payments; unknown quote/payment decisions stay visible |
| Library lending     | `emit examples/mvp/library.pym --entry lend --target json --scope examples/mvp/library.scope.json --out /tmp/library-model.json`, then `simulate` with the same entry/scope                                                        | Remove suspended/quota guards in a buffer: the assertion finds a forbidden loan. Restore guards and run Verify                                                                                                             | Different domain: records, list cardinalities, pure reusable eligibility, tagged rejection outcomes      |

`verify` and `simulate` use the built-in engines in the CLI, Studio and MCP.
No downloads happen implicitly.

## Can a queue poll forever?

Save this as `queue.pym`. While a job is pending, the worker can poll or
finish it. The `drained` rule asks whether the job eventually finishes.

```pym
machine Queue {
  state pending: Bool = true;
  event poll when pending {}
  event finish when pending { pending = false; }
  eventually drained = !pending;
}
```

Run both commands in the folder containing the file. From a source build,
use `./pymtheg` in place of `pymtheg` at the repository root.

```sh
pymtheg verify queue.pym --entry Queue
pymtheg simulate queue.pym --entry Queue
```

Verify reports **B015** (exit 1). Replay shows a single step, `poll`.
It leaves the state unchanged, so the worker can repeat it forever.
Each poll satisfies the assumption that some enabled event runs.

Replace the contents of the same file with this version and run both
commands again. The only change is adding `fair` to `finish`.

```pym
machine Queue {
  state pending: Bool = true;
  event poll when pending {}
  fair event finish when pending { pending = false; }
  eventually drained = !pending;
}
```

Verify now exits 0. Under **weak fairness**, `finish` must eventually run
if it stays enabled. It stays enabled through every poll, so the infinite
loop is excluded. What prevents the real worker from always choosing
to poll? If nothing does, keep the first model.

Simulate reports **B108** (exit 2) for both versions. A finite sample
cannot establish that every run eventually finishes.

In [Studio](studio.md), choose **Try it** on each version of `queue.pym`.
Open **Compare** on the second run and select the first Verify run under
**Previous run**. **Eventually rules** shows the counterexample alongside
the result that depends on weak fairness for `finish`.

## Would the invariant catch a broken switch?

Pressing the switch should turn on the light. Save this as `switch.pym`
in the folder where you run the commands.

```pym
machine Switch {
  state pressed: Bool = false;
  state powered: Bool = false;
  state lit: Bool = false;
  event press when !pressed {
    pressed = true;
    powered = true;
    lit = true;
  }
  invariant light = lit == powered;
}
```

Run `pymtheg verify switch.pym --entry Switch`. It exits 0. Now copy the
file to `faulty.pym`. In the copy, change the last two assignments in
`press` to `powered = false;` and `lit = false;`. Keep `pressed = true;`.

```sh
pymtheg control faulty.pym --entry Switch --invariant light --event press
```

The fault **survived** (exit 1). The light stays off after the press, but
the two outputs still agree. The invariant checks only that agreement.

In both files, replace the invariant with `invariant light = lit == pressed;`.
Now the rule compares the light with the recorded button press, which the
fault leaves intact. Run both commands again.

```sh
pymtheg verify switch.pym --entry Switch
pymtheg control faulty.pym --entry Switch --invariant light --event press
```

Both exit 0. The original still passes, and the control says **caught**
with a source replay of `press`. This checks one specific fault. If the
fault also erased the record of the press, the new rule could miss it.
