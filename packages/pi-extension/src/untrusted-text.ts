import { truncateHead } from "@earendil-works/pi-coding-agent";

/**
 * The time a Markdown parser needs grows with the square of the marks in one paragraph, and faster still with lists in
 * lists: "- - - - a". This much takes about a second at most, also for a text made to be slow. Ordinary replies stay
 * below it, except those with a table or a list of about a thousand rows.
 */
export function quickToParse(text: string): boolean {
  const cost = text
    .split(/\n[ \t]*\n/u)
    .map((part) => (part.match(/[*.#_+>\-=()[\]\x60]/gu)?.length ?? 0) ** 2)
    .reduce((sum, square) => sum + square, 0);
  const lists = text.match(/^[ \t]*(?:(?:[-+*>]|\d{1,9}[.)])[ \t]+)+/gmu) ?? [];
  return (
    text.length <= 400_000 &&
    cost <= 200_000_000 &&
    lists.join("").length <= 20_000 &&
    lists.every(({ length }) => length <= 200)
  );
}

/** As much of a long text as Pi shows at once, and how much more is saved. For the person who decides about the save. */
export function beginningOf(text: string, where = ""): string {
  // One very long line would show nothing at all.
  const shown = truncateHead(text.replace(/.{1000}(?=.)/gu, "$&\n"));
  return shown.truncated
    ? `${shown.content}\n[${shown.totalLines - shown.outputLines} more lines are saved too but not shown here.${where}]`
    : text;
}

export function wrapUntrustedSource(value: string): string {
  const lines: string[] = [];
  for (const originalLine of value.split("\n")) {
    const inertLine = Array.from(originalLine, (character) => {
      const code = character.charCodeAt(0);
      const unsafe =
        code <= 0x09 ||
        (code >= 0x0b && code <= 0x1f) ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0x2028 ||
        code === 0x2029 ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069);
      return unsafe ? `\\u${code.toString(16).padStart(4, "0")}` : character;
    }).join("");
    if (inertLine.length === 0) {
      lines.push("");
      continue;
    }
    for (let offset = 0; offset < inertLine.length; offset += 1_000) {
      lines.push(inertLine.slice(offset, offset + 1_000));
    }
  }
  return lines.join("\n");
}
