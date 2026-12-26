// SPDX-License-Identifier: MIT
// What a component takes and gives back, in words, to read beside the code.
import type { Ref } from "react";
import type { SymbolView } from "../../src/studio/protocol";
import { describeShape } from "../../src/studio/shape-description";
export { describeShape } from "../../src/studio/shape-description";

export function InterfaceHint({
  symbol,
  current,
  dialog,
}: {
  symbol: SymbolView;
  current: boolean;
  dialog: Ref<HTMLDialogElement>;
}) {
  return (
    <dialog
      ref={dialog}
      className="block-picker interface-hint"
      aria-label={`${symbol.name}: what goes in and comes back`}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div>
        <header>
          <h2>{symbol.name}: what goes in and comes back</h2>
          <form method="dialog">
            <button className="text-link">Close</button>
          </form>
        </header>
        {!current && (
          <p>
            As last checked. Check again if you changed its inputs or output.
          </p>
        )}
        <dl>
          {symbol.callable?.parameters.length ? (
            symbol.callable.parameters.map((p) => (
              <div key={p.name}>
                <dt>{p.name}</dt>
                <dd>
                  {describeShape(p.shape)}
                  {p.mode === "take"
                    ? "; this call takes ownership"
                    : p.mode === "borrow"
                      ? "; this call only borrows it"
                      : p.mode === "borrow mut"
                        ? "; this call borrows it and may change its data"
                        : ""}
                  {p.bound ? `; declared limit ${p.bound}` : ""}
                </dd>
              </div>
            ))
          ) : (
            <div>
              <dt>Inputs</dt>
              <dd>This component takes no inputs.</dd>
            </div>
          )}
          {symbol.callable && (
            <div>
              <dt>Returns</dt>
              <dd>{describeShape(symbol.callable.result)}</dd>
            </div>
          )}
        </dl>
      </div>
    </dialog>
  );
}
