// SPDX-License-Identifier: MIT
/** A question's answer as the record read gives it (the satisfiers that
 * make it answered, by the rule its status reads); open until there is one. */
export function QuestionAnswer({
  answers,
  byId,
  inspect,
  limit = answers.length,
}: {
  answers: string[];
  byId?: ReadonlyMap<string, { name: string }>;
  inspect?: ((id: string) => void | Promise<void>) | undefined;
  limit?: number;
}) {
  if (!answers.length)
    return <p>Open: nothing that satisfies this question is settled yet.</p>;
  return (
    <p>
      Answered by:{" "}
      {answers.slice(0, limit).map((id, i) => (
        <span key={id}>
          {i > 0 && ", "}
          {inspect ? (
            <button
              type="button"
              className="text-link"
              onClick={() => void inspect(id)}
            >
              {byId?.get(id)?.name ?? id}
            </button>
          ) : (
            id
          )}
        </span>
      ))}
      {answers.length > limit && ` and ${answers.length - limit} more`}
    </p>
  );
}
