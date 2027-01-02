import { fromMarkdown } from "mdast-util-from-markdown";
import { containsDetectedSecret } from "pi-bookie-core";
import { quickToParse } from "./untrusted-text.js";

/** A question, an answer, a next step or a check: one long paragraph. */
export const MAX_LINE = 4_000;
export const MAX_TITLE = 2_000;
/** The answers that a question offers. */
export const MAX_OPTIONS = 50;
export const MAX_OPTION = 1_000;

/** The sections behind the text of a note, which is the first one. */
const headings = [
  "Changed artifacts",
  "Decisions",
  "Evidence",
  "Validation",
  "Unresolved work",
  "Next action",
  "Source session",
];

export function validOpenChoice(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_LINE &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) &&
    !/^(?:none|n\/a|nothing(?: recorded)?|no additional information recorded|omitted by sensitivity policy)\.?$/iu.test(
      value.trim(),
    ) &&
    !containsDetectedSecret(value)
  );
}

// Only read an explicitly labelled choice in ordinary, first-party prose. Skip
// block quotes, code, links and ambiguous multiple choices.
export function markedOpenChoice(text: string): string | undefined {
  // Of a reply that is too much for the parser, only the paragraphs with these words.
  const parts = (
    quickToParse(text) ? [text] : text.split(/\n[ \t]*\n/u)
  ).filter((part) => /open choice:/iu.test(part) && quickToParse(part));
  const matches = new Set<string>();
  for (const block of parts.flatMap((part) => fromMarkdown(part).children)) {
    if (block.type !== "paragraph") continue;
    const content: string[] = [];
    for (const part of block.children) {
      if (part.type === "text") content.push(part.value);
      else if (
        part.type === "strong" &&
        part.children.every((x) => x.type === "text")
      ) {
        content.push(
          part.children.map((x) => (x.type === "text" ? x.value : "")).join(""),
        );
      } else content.push("\uFFFC");
    }
    for (const line of content.join("").split("\n")) {
      const match = /^Open choice:[ \t]+(.+)$/iu.exec(line);
      const choice = match?.[1]?.trim();
      if (!choice) continue;
      if (choice.includes("\uFFFC") || !validOpenChoice(choice)) return;
      matches.add(choice);
    }
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}

// Only unambiguous, structured managed Activities can supply a decision.
// The text of a note may have headings of its own: the fixed sections begin at the last "Changed artifacts".
export function activitySections(
  body: string,
): Record<string, string> | undefined {
  // Canonicalize the parsed fields only. Authority still binds the exact source bytes.
  const text = body.replaceAll("\r\n", "\n").trim();
  const first = "# Outcome\n";
  const at = text.lastIndexOf("\n# Changed artifacts\n");
  if (!text.startsWith(first) || at < 0) return;
  const parts = text.slice(at + 1).split(/^# (.+)[\r\n]+/gmu);
  const names = parts.filter((_, index) => index % 2 === 1);
  if (
    parts[0] !== "" ||
    names.length < headings.length - 1 ||
    names.length > headings.length ||
    names.some((name, index) => name !== headings[index])
  )
    return;
  return Object.fromEntries([
    ["Outcome", text.slice(first.length, at).trim()],
    ...names.map((name, index) => [name, parts[2 + index * 2]?.trim() ?? ""]),
  ]) as Record<string, string>;
}

export function choiceFromActivity(body: string): string | undefined {
  const unresolved = activitySections(body)?.["Unresolved work"];
  return validOpenChoice(unresolved) ? unresolved : undefined;
}

/** For a place that shows only the beginning. The whole text stays in the note. */
export const shorten = (text: string, max: number) =>
  text.length <= max
    ? text
    : text
        .slice(0, max - 1)
        .replace(/[\ud800-\udbff]$/u, "")
        .trimEnd() + "…";

export type ChoiceRecommendation = {
  option: string;
  reason: string;
  evidence: string;
};
export type ChoiceGuidance = {
  options: string[];
  recommendation?: ChoiceRecommendation;
};

/** Half an emoji, left by a cut elsewhere: a file cannot hold it, and one sign is no reason to lose a note. */
export const wellFormed = (text: string) => text.replace(/\p{Cs}/gu, "\ufffd");

/** A title, a next step or a question is one line: a line break in it means a space. */
export const oneLine = <T>(text: T) =>
  typeof text === "string"
    ? wellFormed(text.replace(/\s*[\p{Cc}\p{Zl}\p{Zp}]+\s*/gu, " ").trim())
    : text;

export const safeChoiceLine = (
  value: unknown,
  max = MAX_LINE,
): value is string =>
  typeof value === "string" &&
  value.trim() === value &&
  value.length > 0 &&
  value.length <= max &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) &&
  !containsDetectedSecret(value);

const mapping = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// Recommendations must cite text actually retained with this choice. Neither an
// option nor its position implies a recommendation.
export function choiceGuidance(
  options: unknown,
  recommendation: unknown,
  summary: string,
  deliveryUrl?: string,
): ChoiceGuidance | undefined {
  if (
    !Array.isArray(options) ||
    options.length > MAX_OPTIONS ||
    !options.every((value) => safeChoiceLine(value, MAX_OPTION)) ||
    new Set(options).size !== options.length
  )
    return;
  if (recommendation === undefined) return { options: [...options] };
  if (
    !mapping(recommendation) ||
    Object.keys(recommendation).some(
      (k) => !["option", "reason", "evidence"].includes(k),
    )
  )
    return;
  const { option, reason, evidence } = recommendation;
  if (
    typeof option !== "string" ||
    !options.includes(option) ||
    !safeChoiceLine(reason) ||
    !safeChoiceLine(evidence) ||
    (!summary.includes(evidence) && evidence !== deliveryUrl)
  )
    return;
  return {
    options: [...options],
    recommendation: { option, reason, evidence },
  };
}

/** Preserve both alternatives verbatim only when an older question already separates them. */
export function statedAlternatives(label: string): string[] {
  if (!validOpenChoice(label)) return [];
  const pair =
    /^which [^:,()?!]+ \(([^()]+) vs\. ([^()]+)\)[.?]?$/iu.exec(label) ??
    /^should [^:,()?!]+? use (.+), or (.+)\?$/iu.exec(label);
  if (!pair) return [];
  const options = pair.slice(1);
  if (
    new Set(options).size !== 2 ||
    options.some(
      (value) =>
        !safeChoiceLine(value, MAX_OPTION) ||
        !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} '\u2019/-]*$/u.test(value) ||
        /\b(?:or|versus|vs|if|unless|instead)\b/iu.test(value),
    )
  )
    return [];
  return options;
}
