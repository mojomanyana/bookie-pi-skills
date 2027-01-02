import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { containsDetectedSecret } from "pi-bookie-core";
import { quickToParse } from "./untrusted-text.js";

const domainLabel = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/iu;
const localSuffix =
  /\.(?:alt|arpa|corp|example|home|internal|intranet|invalid|lan|local|localdomain|localhost|onion|private|test)$/iu;
const restrictedSegment =
  /^(?:auth|invite|invites|join|magic-link|password-reset|private|reset-password|secret|share-token|signin|token|tokens)$/iu;
const opaqueSegment =
  /(?:[a-f\d]{24,}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|(?=[a-z\d]{24})(?=[a-z]*\d)[a-z\d]{24,})/iu;

// This is a conservative format for a model-selected public reference, not a
// network reachability or sensitivity classifier. Never resolve or fetch it.
export function isDeliveryUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  const parts = /^https:\/\/([A-Za-z\d.-]+)(\/[A-Za-z\d._~/-]*)?$/u.exec(value);
  if (!parts || !value.startsWith("https://")) return false;
  const host = parts[1]!;
  const labels = host.split(".");
  if (
    host.length > 253 ||
    labels.length < 2 ||
    labels.some(
      (label) =>
        !domainLabel.test(label) ||
        restrictedSegment.test(label) ||
        opaqueSegment.test(label),
    ) ||
    !/^[a-z]{2,63}$/iu.test(labels.at(-1)!) ||
    localSuffix.test(host)
  )
    return false;
  const path = parts[2] || "";
  return (
    !path.includes("//") &&
    !path
      .split("/")
      .some(
        (segment) =>
          segment.startsWith(".") ||
          restrictedSegment.test(segment) ||
          opaqueSegment.test(segment),
      ) &&
    !containsDetectedSecret(value)
  );
}

/** The marks behind a link belong to the sentence. The look back keeps a long row of them from being tried from each one. */
const withoutMarks = (link: string) =>
  link.replace(/(?<![.,;:!?*)\]}])[.,;:!?*)\]}]+$/u, "");

/** For a text that is too much for the parser: every link in it, also one in an example. */
const allLinks = (text: string) =>
  new Set(
    text.match(/https:\/\/[^\s<>()[\]|\x60"“”‘’']+/gu)?.map(withoutMarks),
  );

/** The links that a reader of this text sees. */
export function linksIn(text: string): Set<string> {
  if (!quickToParse(text)) return allLinks(text);
  const links = new Set<string>();
  const references = new Set<string>();
  const definitions = new Map<string, string>();
  function inspect(node: Nodes): string {
    switch (node.type) {
      case "definition":
        if (!definitions.has(node.identifier))
          definitions.set(node.identifier, node.url);
        break;
      case "linkReference":
        references.add(node.identifier);
        break;
      case "link":
        links.add(node.url);
        break;
      case "text":
        return node.value;
      case "break":
        return "\n";
      default:
        if (
          "children" in node &&
          !node.children.some((child) => child.type === "html")
        ) {
          const plain = node.children.map(inspect).join("");
          if (node.type === "paragraph" || node.type === "heading") {
            for (const match of plain.matchAll(
              /(?:^|[\s("'“‘])(https:\/\/[^\s<>"“”‘’']+)/gu,
            ))
              links.add(withoutMarks(match[1]!));
          } else return plain;
        }
    }
    // A bare link must not continue through excluded or non-text content.
    return "\uFFFC";
  }
  try {
    inspect(fromMarkdown(text));
    for (const id of references) links.add(definitions.get(id) ?? "");
    return links;
  } catch {
    return allLinks(text);
  }
}

export const mentionsDeliveryUrl = (text: string, url: string) =>
  isDeliveryUrl(url) && linksIn(text).has(url);
