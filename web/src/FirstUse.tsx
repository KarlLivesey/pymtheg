// SPDX-License-Identifier: MIT
// The first-use page of an empty workspace: open the architecture workspace
// or start a small design from a recipe.
export function FirstUse({
  onArchitecture,
  onNewDesign,
  onSetup,
}: {
  onArchitecture: () => void;
  onNewDesign: () => void;
  /** Present when this folder has no Pymtheg project yet. */
  onSetup?: (() => void) | undefined;
}) {
  return (
    <section className="first-use">
      <span className="eyebrow">WORK OUT THE DESIGN BEFORE THE CODE</span>
      <h2>Bring your design together</h2>
      <p>
        Keep the whole architecture in one place, then check the parts where a
        decision needs testing.
      </p>
      {onSetup && (
        <p className="first-use-setup" role="status">
          This folder is not set up as a Pymtheg project yet. Setting it up
          names the project and asks whether you trust the repository.{" "}
          <button className="button secondary" onClick={onSetup}>
            Set up this project
          </button>
        </p>
      )}
      <div className="first-use-doors">
        <article>
          <h3>Plan your architecture</h3>
          <p>
            Bring existing documents, requirements and decisions together. Link
            plans to contracts and keep track of changes and open questions.
          </p>
          <button className="button primary" onClick={onArchitecture}>
            Open architecture workspace
          </button>
        </article>
        <article>
          <h3>Try a small design</h3>
          <p>
            Describe inputs, a business decision or a retry. See missing cases
            and repeated work with a guided example.
          </p>
          <button className="button secondary" onClick={onNewDesign}>
            Start with a recipe
          </button>
        </article>
      </div>
      <div className="first-use-steps">
        <article>
          <b>1. Choose a small question</b>
          <p>For example: will these calls fit the budget?</p>
        </article>
        <article>
          <b>2. Describe the inputs and steps</b>
          <p>Use a form or edit the design text. No service is run.</p>
        </article>
        <article>
          <b>3. Check, change, check again</b>
          <p>See the consequence of one decision while it is easy to change.</p>
        </article>
      </div>
    </section>
  );
}
