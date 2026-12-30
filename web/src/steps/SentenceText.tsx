// SPDX-License-Identifier: MIT
import type { Sentence } from "../../../src/reporting/sentence";

/** What is longer stands on a line of its own. */
const longCode = 32;

/** A sentence with its names set off; nothing here reads it again. */
export const SentenceText = ({ parts }: { parts: Sentence }) =>
  parts.map(({ kind, text }, i) => {
    switch (kind) {
      case "name":
        return <strong key={i}>{text}</strong>;
      case "value":
        return <span key={i}>{text}</span>;
      case "code":
        return (
          <code key={i} className={text.length > longCode ? "is-long" : ""}>
            {text}
          </code>
        );
      case "open":
        return (
          <mark key={i}>
            <b>Still to decide:</b> {text}
          </mark>
        );
      default:
        return text;
    }
  });
