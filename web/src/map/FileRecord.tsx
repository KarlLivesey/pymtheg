// SPDX-License-Identifier: MIT
// A declaration of the design files, beside the map.
import type { MapTies } from "../../../src/shared/plan-map";
import type { SymbolView } from "../../../src/studio/protocol";
import { Button } from "../ui/Button";

export function FileRecord({
  symbol,
  ties,
  onChoose,
  onOpen,
}: {
  symbol: SymbolView;
  ties: MapTies;
  onChoose: (id: string) => void;
  onOpen: () => void;
}) {
  return (
    <div className="design-focus">
      <article>
        <div className="design-context">
          <span>{symbol.kind} in the design files</span>
        </div>
        <h2 tabIndex={-1}>{symbol.name}</h2>
        <Button look="primary" onClick={onOpen}>
          Open in Designs
        </Button>
      </article>
      {(
        [
          ["Uses", ties.ties.filter(({ how }) => how === "needs")],
          ["Used by", ties.ties.filter(({ how }) => how === "neededBy")],
        ] as const
      ).map(
        ([title, all]) =>
          all.length > 0 && (
            <section key={title} className="design-links" aria-label={title}>
              <h3>{title}</h3>
              {all.map(({ id, title: name, kind }) => (
                <button
                  key={id}
                  type="button"
                  className="design-link"
                  onClick={() => onChoose(id)}
                >
                  <strong>{name}</strong>
                  <span>{kind}</span>
                </button>
              ))}
            </section>
          ),
      )}
    </div>
  );
}
