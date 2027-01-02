import {
  laterNotes,
  sourceFor,
  signalsFor,
  validationLimits,
} from "./query-source.js";
import { createPathTracker, verifyTrackedPaths } from "./vault-filesystem.js";
import { positiveLimit } from "./bounded-limit.js";
import { Buffer } from "node:buffer";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_MAX_CONCEPT_BYTES } from "./concept-loader.js";
import { DEFAULT_MAX_VAULT_CONCEPTS } from "./vault-limits.js";
import { hasLoneSurrogate } from "./concept-mutation-model.js";
import type {
  FilesystemConceptSignals,
  FilesystemConceptSource,
  FilesystemSearchFilters,
  FilesystemSearchHit,
  FilesystemRecallHit,
  RecallVaultOptions,
  RecallVaultRequest,
  RecallVaultResult,
  FilesystemSuggestionHit,
  SuggestVaultOptions,
  SuggestVaultRequest,
  SuggestVaultResult,
  InspectConceptFailure,
  InspectConceptOptions,
  InspectConceptResult,
  InspectConceptSelector,
  InspectConceptSuccess,
  SearchVaultOptions,
  SearchVaultRequest,
  SearchVaultResult,
} from "./filesystem-query-model.js";
import { throwIfAborted } from "./vault-cancellation.js";
import { compareText, createDiagnostic } from "./vault-diagnostics.js";
import type { VaultDiagnostic } from "./vault-diagnostics.js";
import type { PathTracker, ValidationLimits } from "./vault-model.js";
import {
  scanVaultForQuery,
  type ScannedQueryConcept,
  type VaultQueryScanResult,
} from "./vault-query-scan.js";

/** Enough for a pasted page of text. */
export const MAX_FILESYSTEM_QUERY_BYTES = 40_960;
export const DEFAULT_MAX_SEARCH_RESULTS = 50;
export const DEFAULT_MAX_SEARCH_EXCERPT_BYTES = 1_024;
export const DEFAULT_MAX_SEARCH_TEXT_BYTES = 32_768;
export const DEFAULT_MAX_INSPECT_CONTENT_BYTES = DEFAULT_MAX_CONCEPT_BYTES;
export const DEFAULT_MAX_RECALL_RESULTS = 10;
export const MAX_RECALL_RESULTS = 50;

const filterNames = [
  "type",
  "project",
  "status",
  "state",
  "sensitivity",
  "tag",
] as const;
const requestNames = new Set(["query", "filters"]);
const filterNameSet = new Set<string>(filterNames);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

interface QueryLimits {
  readonly validation: ValidationLimits;
  readonly offset: number;
  readonly maxResults: number;
  readonly maxExcerptBytes: number;
  readonly maxTotalTextBytes: number;
}

interface PendingHit {
  readonly source: FilesystemConceptSource;
  readonly signals: FilesystemConceptSignals;
  readonly sourcePath: string;
  readonly matchedField: "title" | "body";
  readonly title: string;
  readonly titleTruncated: boolean;
  readonly excerpt: string;
  readonly excerptOffset?: number;
  readonly excerptTruncated: boolean;
}

/** How far to skip, in hits or in bytes. */
function startAt(name: string, value: number | undefined): number {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${name} must be a whole number from 0`);
  return value;
}

function queryLimits(options: SearchVaultOptions): QueryLimits {
  return {
    validation: validationLimits(options),
    offset: startAt("offset", options.offset),
    maxResults: positiveLimit(
      "maxResults",
      options.maxResults,
      DEFAULT_MAX_SEARCH_RESULTS,
      DEFAULT_MAX_VAULT_CONCEPTS,
    ),
    maxExcerptBytes: positiveLimit(
      "maxExcerptBytes",
      options.maxExcerptBytes,
      DEFAULT_MAX_SEARCH_EXCERPT_BYTES,
    ),
    maxTotalTextBytes: positiveLimit(
      "maxTotalTextBytes",
      options.maxTotalTextBytes,
      DEFAULT_MAX_SEARCH_TEXT_BYTES,
      DEFAULT_MAX_CONCEPT_BYTES,
    ),
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateScalar(name: string, value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    hasLoneSurrogate(value) ||
    Buffer.byteLength(value, "utf8") > MAX_FILESYSTEM_QUERY_BYTES
  ) {
    throw new TypeError(
      `${name} must be a non-empty Unicode string of at most ${MAX_FILESYSTEM_QUERY_BYTES} UTF-8 bytes`,
    );
  }
}

function validateSearchRequest(
  request: SearchVaultRequest,
): FilesystemSearchFilters {
  if (!isRecord(request)) throw new TypeError("request must be an object");
  if (Object.keys(request).some((name) => !requestNames.has(name))) {
    throw new TypeError("request contains an unsupported field");
  }
  validateScalar("query", request.query);
  if (request.filters === undefined) return {};
  if (!isRecord(request.filters)) {
    throw new TypeError("filters must be an object");
  }
  if (Object.keys(request.filters).some((name) => !filterNameSet.has(name))) {
    throw new TypeError("filters contain an unsupported field");
  }
  for (const name of filterNames) {
    const value = request.filters[name];
    if (value !== undefined) validateScalar(`filters.${name}`, value);
  }
  return request.filters;
}

function validateRoot(root: unknown): asserts root is string | URL {
  if (typeof root !== "string" && !(root instanceof URL)) {
    throw new TypeError("root must be a filesystem path or file URL");
  }
}

function truncateUtf8Prefix(
  value: string,
  maximumBytes: number,
): {
  readonly value: string;
  readonly byteLength: number;
  readonly truncated: boolean;
} {
  const bytes = encoder.encode(value);
  if (bytes.byteLength <= maximumBytes) {
    return { value, byteLength: bytes.byteLength, truncated: false };
  }
  let end = maximumBytes;
  while (
    end > 0 &&
    end < bytes.byteLength &&
    ((bytes[end] ?? 0) & 0xc0) === 0x80
  ) {
    end -= 1;
  }
  const truncated = decoder.decode(bytes.subarray(0, end));
  return { value: truncated, byteLength: end, truncated: true };
}

interface Excerpt {
  readonly value: string;
  readonly start: number;
  readonly truncated: boolean;
}

function excerptAt(
  value: string,
  matchIndex: number,
  query: string,
  maximumBytes: number,
): Excerpt {
  if (Buffer.byteLength(value, "utf8") <= maximumBytes) {
    return { value, start: 0, truncated: false };
  }
  let windowStart = Math.max(0, matchIndex - maximumBytes);
  if (
    windowStart > 0 &&
    value.charCodeAt(windowStart) >= 0xdc00 &&
    value.charCodeAt(windowStart) <= 0xdfff
  ) {
    windowStart += 1;
  }
  let windowEnd = Math.min(
    value.length,
    matchIndex + query.length + maximumBytes,
  );
  if (
    windowEnd < value.length &&
    value.charCodeAt(windowEnd - 1) >= 0xd800 &&
    value.charCodeAt(windowEnd - 1) <= 0xdbff
  ) {
    windowEnd -= 1;
  }
  const window = value.slice(windowStart, windowEnd);
  const points = Array.from(window);
  const matchPoint = Array.from(value.slice(windowStart, matchIndex)).length;
  const queryPoints = Array.from(query);
  let start = matchPoint;
  let end = Math.min(points.length, matchPoint + queryPoints.length);
  let selected = points.slice(start, end).join("");
  if (Buffer.byteLength(selected, "utf8") > maximumBytes) {
    return {
      value: truncateUtf8Prefix(selected, maximumBytes).value,
      start: matchIndex,
      truncated: true,
    };
  }
  let selectedBytes = Buffer.byteLength(selected, "utf8");
  while (start > 0 || end < points.length) {
    let changed = false;
    if (start > 0) {
      const addedBytes = Buffer.byteLength(points[start - 1]!, "utf8");
      if (selectedBytes + addedBytes <= maximumBytes) {
        start -= 1;
        selectedBytes += addedBytes;
        changed = true;
      }
    }
    if (end < points.length) {
      const addedBytes = Buffer.byteLength(points[end]!, "utf8");
      if (selectedBytes + addedBytes <= maximumBytes) {
        end += 1;
        selectedBytes += addedBytes;
        changed = true;
      }
    }
    if (!changed) break;
  }
  selected = points.slice(start, end).join("");
  return {
    value: selected,
    start: windowStart + points.slice(0, start).join("").length,
    truncated: true,
  };
}

/** Where a part of the text stands in the file, in bytes. The beginning needs no number. */
function placeOf(
  concept: ScannedQueryConcept,
  start: number,
): { readonly excerptOffset?: number } {
  return start === 0
    ? {}
    : {
        excerptOffset:
          concept.sourceBytes.byteLength -
          Buffer.byteLength(concept.bodyText.slice(start), "utf8"),
      };
}

/** The beginning of the text or, when a word stands only further down, the first such place. Always the exact source. */
function excerptWith(
  concept: ScannedQueryConcept,
  words: readonly string[],
  maximumBytes: number,
): Excerpt {
  const { bodyText } = concept;
  const beginning = truncateUtf8Prefix(bodyText, maximumBytes);
  if (beginning.truncated) {
    const shown = new Set(recallWords(beginning.value));
    const missing = new Set(words.filter((word) => !shown.has(word)));
    if (missing.size)
      for (const match of bodyText.matchAll(/[\p{L}\p{N}]+/gu))
        if (recallWords(match[0]).some((word) => missing.has(word)))
          return excerptAt(bodyText, match.index, match[0], maximumBytes);
  }
  return { value: beginning.value, start: 0, truncated: beginning.truncated };
}

function matchesFilters(
  concept: ScannedQueryConcept,
  filters: FilesystemSearchFilters,
): boolean {
  return (
    (filters.type === undefined || concept.type === filters.type) &&
    (filters.project === undefined || concept.project === filters.project) &&
    (filters.status === undefined || concept.status === filters.status) &&
    (filters.state === undefined || concept.state === filters.state) &&
    (filters.sensitivity === undefined ||
      concept.sensitivity === filters.sensitivity) &&
    (filters.tag === undefined || concept.tags.includes(filters.tag))
  );
}

function rootLabel(root: string | URL): string {
  try {
    return resolve(root instanceof URL ? fileURLToPath(root) : root);
  } catch {
    return "<invalid>";
  }
}

function selectorValue(
  selector: InspectConceptSelector,
):
  | { readonly kind: "path"; readonly value: string }
  | { readonly kind: "uid"; readonly value: string }
  | undefined {
  if (!isRecord(selector)) return undefined;
  const keys = Object.keys(selector);
  if (keys.length !== 1) return undefined;
  if (keys[0] === "uid" && typeof selector.uid === "string") {
    return /^[A-Z]{3}-[0-7][0-9A-HJKMNP-TV-Z]{25}$/u.test(selector.uid)
      ? { kind: "uid", value: selector.uid }
      : undefined;
  }
  if (keys[0] !== "path" || typeof selector.path !== "string") {
    return undefined;
  }
  const path = selector.path;
  if (
    path.length === 0 ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    !path.endsWith(".md") ||
    path.includes("\\") ||
    path.includes(":") ||
    path.includes("%") ||
    path.includes("?") ||
    path.includes("#") ||
    hasLoneSurrogate(path) ||
    Buffer.byteLength(path, "utf8") > 4_097
  ) {
    return undefined;
  }
  const segments = path.slice(1).split("/");
  const name = segments.at(-1);
  if (
    name === ".md" ||
    name === "index.md" ||
    name === "log.md" ||
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        segment.toLowerCase() === ".git" ||
        Buffer.byteLength(segment, "utf8") > 255 ||
        [...segment].some((character) => {
          const codePoint = character.codePointAt(0) ?? 0;
          return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
        }),
    )
  ) {
    return undefined;
  }
  return { kind: "path", value: path };
}

function withDiagnostic(
  diagnostics: readonly VaultDiagnostic[],
  diagnostic: VaultDiagnostic,
): readonly VaultDiagnostic[] {
  return Object.freeze(
    [...diagnostics, diagnostic].sort(
      (left, right) =>
        compareText(left.file, right.file) ||
        compareText(left.code, right.code),
    ),
  );
}

function inspectFailure(
  root: string,
  reason: InspectConceptFailure["reason"],
  complete: boolean,
  rejectedConcepts: number,
  diagnostics: readonly VaultDiagnostic[],
  diagnosticsTruncated: boolean,
): InspectConceptFailure {
  return {
    ok: false,
    mode: "filesystem",
    root,
    reason,
    rejectedConcepts,
    complete,
    diagnostics,
    diagnosticsTruncated,
  };
}

const byPath = (left: PendingHit, right: PendingHit) =>
  compareText(left.sourcePath, right.sourcePath);

export async function searchVault(
  root: string | URL,
  request: SearchVaultRequest,
  options: SearchVaultOptions = {},
): Promise<SearchVaultResult> {
  validateRoot(root);
  const limits = queryLimits(options);
  const end = limits.offset + limits.maxResults;
  const filters = validateSearchRequest(request);
  if (options.include !== undefined && typeof options.include !== "function")
    throw new TypeError("search include must be a function");
  throwIfAborted(options.signal);
  let pending: PendingHit[] = [];
  const later = laterNotes(options.include);
  let matchedCount = 0;

  const scan = await scanVaultForQuery({
    rootPath: root,
    limits: limits.validation,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    visit(concept) {
      later.add(concept);
      if (concept.excluded || !matchesFilters(concept, filters)) return;
      const titleIndex = concept.title.indexOf(request.query);
      const bodyIndex = concept.bodyText.indexOf(request.query);
      if (titleIndex === -1 && bodyIndex === -1) return;
      if (
        options.include &&
        !options.include({
          source: sourceFor(concept),
          ...signalsFor(concept),
        })
      )
        return;
      matchedCount += 1;
      const last = pending.at(-1);
      if (
        !options.currentOnly &&
        pending.length === end &&
        last !== undefined &&
        compareText(concept.sourcePath, last.sourcePath) >= 0
      ) {
        return;
      }
      const matchedField = titleIndex === -1 ? "body" : "title";
      const matchedValue =
        matchedField === "title" ? concept.title : concept.bodyText;
      const matchIndex = matchedField === "title" ? titleIndex : bodyIndex;
      const title = truncateUtf8Prefix(concept.title, limits.maxExcerptBytes);
      const excerpt = excerptAt(
        matchedValue,
        matchIndex,
        request.query,
        limits.maxExcerptBytes,
      );
      pending.push({
        source: sourceFor(concept),
        signals: signalsFor(concept),
        sourcePath: concept.sourcePath,
        matchedField,
        title: title.value,
        titleTruncated: title.truncated,
        excerpt: excerpt.value,
        ...(matchedField === "body" ? placeOf(concept, excerpt.start) : {}),
        excerptTruncated: excerpt.truncated,
      });
      // Which notes are replaced is known only after the last one.
      if (options.currentOnly || pending.length < end) return;
      pending.sort(byPath);
      if (pending.length > end) pending.pop();
    },
  });
  if (options.currentOnly) {
    pending = pending.filter((hit) => !later.of(hit.sourcePath).replacedBy);
    matchedCount = pending.length;
  }
  pending = pending.sort(byPath).slice(limits.offset, end);

  if (!scan.safeToReturn) {
    return {
      mode: "filesystem",
      root: scan.root,
      results: Object.freeze([]),
      matchedCount: 0,
      rejectedConcepts: scan.rejectedConcepts,
      complete: false,
      resultsTruncated: false,
      outputTruncated: false,
      diagnostics: scan.diagnostics,
      diagnosticsTruncated: scan.diagnosticsTruncated,
    };
  }

  let remainingTextBytes = limits.maxTotalTextBytes;
  let outputTruncated = false;
  const results: FilesystemSearchHit[] = [];
  for (const candidate of pending) {
    const title = truncateUtf8Prefix(candidate.title, remainingTextBytes);
    remainingTextBytes -= title.byteLength;
    const excerpt = truncateUtf8Prefix(candidate.excerpt, remainingTextBytes);
    remainingTextBytes -= excerpt.byteLength;
    const titleTruncated = candidate.titleTruncated || title.truncated;
    const excerptTruncated = candidate.excerptTruncated || excerpt.truncated;
    outputTruncated ||= titleTruncated || excerptTruncated;
    results.push(
      Object.freeze({
        source: candidate.source,
        ...candidate.signals,
        ...later.of(candidate.sourcePath),
        title: title.value,
        titleTruncated,
        matchedField: candidate.matchedField,
        excerpt: excerpt.value,
        ...(candidate.excerptOffset === undefined
          ? {}
          : { excerptOffset: candidate.excerptOffset }),
        excerptTruncated,
      }),
    );
  }

  return {
    mode: "filesystem",
    root: scan.root,
    results: Object.freeze(results),
    matchedCount,
    rejectedConcepts: scan.rejectedConcepts,
    complete: scan.complete,
    resultsTruncated: matchedCount > limits.offset + results.length,
    outputTruncated,
    diagnostics: scan.diagnostics,
    diagnosticsTruncated: scan.diagnosticsTruncated,
  };
}

function recallWords(value: string): readonly string[] {
  return [
    ...new Set(
      value
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? [],
    ),
  ];
}

function recallTimestamp(concept: ScannedQueryConcept): {
  recordedAt: string | null;
  recordedAtField: FilesystemRecallHit["recordedAtField"];
  time: number;
} {
  const bookie = concept.frontmatter.bookie;
  const generated = concept.frontmatter.generated;
  const fields = [
    ["bookie.occurred_at", isRecord(bookie) ? bookie.occurred_at : undefined],
    ["generated.at", isRecord(generated) ? generated.at : undefined],
  ] as const;
  for (const [field, value] of fields) {
    if (typeof value !== "string") continue;
    const time = Date.parse(value);
    if (Number.isFinite(time))
      return { recordedAt: value, recordedAtField: field, time };
  }
  return {
    recordedAt: null,
    recordedAtField: null,
    time: Number.NEGATIVE_INFINITY,
  };
}

// Keep only the tracker's original file identities. Do not close over the
// query, result list, grant, or parsed records from the caller.
function emptySourceProbe(tracker: PathTracker) {
  return (signal?: AbortSignal) => verifyTrackedPaths(tracker, signal);
}

/** Bounded lexical recall. It does not change searchVault or perform semantic retrieval. */
export async function recallVault(
  root: string | URL,
  request: RecallVaultRequest,
  options: RecallVaultOptions = {},
): Promise<RecallVaultResult> {
  validateRoot(root);
  if (
    !isRecord(request) ||
    Object.keys(request).some(
      (key) => !["mode", "query", "filters"].includes(key),
    )
  )
    throw new TypeError("recall request contains an unsupported field");
  if (request.mode !== "terms" && request.mode !== "recent")
    throw new TypeError("recall mode must be terms or recent");
  if (request.mode === "recent" && request.query !== undefined)
    throw new TypeError("recent recall does not accept a query");
  const filters = validateSearchRequest({
    query: request.mode === "terms" ? request.query : "recent",
    ...(request.filters === undefined ? {} : { filters: request.filters }),
  });
  const terms = request.mode === "terms" ? recallWords(request.query) : [];
  if (request.mode === "terms" && terms.length === 0)
    throw new TypeError("recall query must contain a letter or number");
  const limits = queryLimits({
    ...options,
    maxResults: options.maxResults ?? DEFAULT_MAX_RECALL_RESULTS,
  });
  if (limits.maxResults > MAX_RECALL_RESULTS)
    throw new RangeError("recall maxResults must not exceed 50");
  const end = limits.offset + limits.maxResults;
  if (options.include !== undefined && typeof options.include !== "function")
    throw new TypeError("recall include must be a function");
  throwIfAborted(options.signal);
  let pending: { hit: FilesystemRecallHit; time: number }[] = [];
  const later = laterNotes(options.include);
  let matchedCount = 0;
  const compare = (
    left: (typeof pending)[number],
    right: (typeof pending)[number],
  ) =>
    (left.time === right.time ? 0 : left.time > right.time ? -1 : 1) ||
    compareText(left.hit.source.path, right.hit.source.path);
  const tracker =
    request.mode === "terms" && typeof options.onEmptySource === "function"
      ? createPathTracker()
      : undefined;
  const scan = await scanVaultForQuery({
    ...(tracker ? { tracker } : {}),
    rootPath: root,
    limits: limits.validation,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    visit(concept) {
      later.add(concept);
      if (concept.excluded || !matchesFilters(concept, filters)) return;
      const source = sourceFor(concept),
        signals = signalsFor(concept);
      // Visibility is checked before counts and the bounded result selection.
      if (options.include && !options.include({ source, ...signals })) return;
      const titleWords = new Set(recallWords(concept.title));
      const bodyWords = new Set(recallWords(concept.bodyText));
      if (!terms.every((term) => titleWords.has(term) || bodyWords.has(term)))
        return;
      matchedCount += 1;
      const stamp = recallTimestamp(concept);
      const matchedField =
        request.mode === "recent"
          ? null
          : terms.every((term) => titleWords.has(term))
            ? "title"
            : terms.every((term) => bodyWords.has(term))
              ? "body"
              : "title-and-body";
      const title = truncateUtf8Prefix(concept.title, limits.maxExcerptBytes);
      // Excerpts remain exact source text; normalized text is never presented as evidence.
      const inTitle = matchedField === "title";
      const excerpt = inTitle
        ? {
            ...truncateUtf8Prefix(concept.title, limits.maxExcerptBytes),
            start: 0,
          }
        : excerptWith(concept, terms, limits.maxExcerptBytes);
      pending.push({
        time: stamp.time,
        hit: {
          source,
          ...signals,
          title: title.value,
          titleTruncated: title.truncated,
          matchedField,
          excerpt: excerpt.value,
          ...placeOf(concept, excerpt.start),
          excerptTruncated: excerpt.truncated,
          recordedAt: stamp.recordedAt,
          recordedAtField: stamp.recordedAtField,
        },
      });
      if (options.currentOnly) return;
      pending.sort(compare);
      if (pending.length > end) pending.pop();
    },
  });
  if (options.currentOnly) {
    pending = pending.filter(
      ({ hit }) => !later.of(hit.source.path).replacedBy,
    );
    matchedCount = pending.length;
    pending.sort(compare);
  }
  pending = pending.slice(limits.offset, end);
  let remaining = limits.maxTotalTextBytes;
  let outputTruncated = false;
  const results = scan.safeToReturn
    ? pending.map(({ hit }) => {
        const title = truncateUtf8Prefix(hit.title, remaining);
        remaining -= title.byteLength;
        const excerpt = truncateUtf8Prefix(hit.excerpt, remaining);
        remaining -= excerpt.byteLength;
        const titleTruncated = hit.titleTruncated || title.truncated;
        const excerptTruncated = hit.excerptTruncated || excerpt.truncated;
        outputTruncated ||= titleTruncated || excerptTruncated;
        return Object.freeze({
          ...hit,
          ...later.of(hit.source.path),
          title: title.value,
          titleTruncated,
          excerpt: excerpt.value,
          excerptTruncated,
        });
      })
    : [];
  if (
    tracker &&
    scan.complete &&
    scan.safeToReturn &&
    !scan.rejectedConcepts &&
    !matchedCount
  ) {
    options.onEmptySource?.(emptySourceProbe(tracker));
  }
  return {
    mode: "filesystem",
    root: scan.root,
    results: Object.freeze(results),
    queryMode: request.mode,
    matching:
      request.mode === "terms" ? "nfkc-lowercase-all-word-tokens" : "none",
    ordering: "recorded-time-desc-path-asc",
    limit: limits.maxResults,
    matchedCount: scan.safeToReturn ? matchedCount : 0,
    rejectedConcepts: scan.rejectedConcepts,
    complete: scan.complete && scan.safeToReturn && scan.rejectedConcepts === 0,
    resultsTruncated:
      scan.safeToReturn && matchedCount > limits.offset + results.length,
    outputTruncated,
    diagnostics: scan.diagnostics,
    diagnosticsTruncated: scan.diagnosticsTruncated,
  };
}

/** Read-only lexical candidates, never a confirmed identity or semantic score. */
export async function suggestVault(
  root: string | URL,
  request: SuggestVaultRequest,
  options: SuggestVaultOptions = {},
): Promise<SuggestVaultResult> {
  validateRoot(root);
  const filters = validateSearchRequest(request);
  const terms = recallWords(request.query);
  if (terms.length === 0)
    throw new TypeError("suggestion query must contain a letter or number");
  const limits = queryLimits({
    ...options,
    maxResults: options.maxResults ?? DEFAULT_MAX_RECALL_RESULTS,
  });
  if (limits.maxResults > MAX_RECALL_RESULTS)
    throw new RangeError("suggestion maxResults must not exceed 50");
  const end = limits.offset + limits.maxResults;
  if (options.include !== undefined && typeof options.include !== "function")
    throw new TypeError("suggestion include must be a function");
  throwIfAborted(options.signal);
  let pending: { hit: FilesystemSuggestionHit; time: number }[] = [];
  const later = laterNotes(options.include);
  let matchedCount = 0;
  const compare = (
    left: (typeof pending)[number],
    right: (typeof pending)[number],
  ) =>
    right.hit.matchedTermCount - left.hit.matchedTermCount ||
    right.hit.titleMatchedTermCount - left.hit.titleMatchedTermCount ||
    (left.time === right.time ? 0 : left.time > right.time ? -1 : 1) ||
    compareText(left.hit.source.path, right.hit.source.path);
  const scan = await scanVaultForQuery({
    rootPath: root,
    limits: limits.validation,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    visit(concept) {
      later.add(concept);
      if (concept.excluded || !matchesFilters(concept, filters)) return;
      const source = sourceFor(concept),
        signals = signalsFor(concept);
      // Ineligible records never influence ranking, visible counts or slots.
      if (options.include && !options.include({ source, ...signals })) return;
      const titleWords = new Set(recallWords(concept.title));
      const bodyWords = new Set(recallWords(concept.bodyText));
      const matchedTerms = terms.filter(
        (term) => titleWords.has(term) || bodyWords.has(term),
      );
      if (matchedTerms.length === 0) return;
      matchedCount += 1;
      const stamp = recallTimestamp(concept);
      const titleMatchedTermCount = matchedTerms.filter((term) =>
        titleWords.has(term),
      ).length;
      const matchedField =
        titleMatchedTermCount === matchedTerms.length
          ? "title"
          : matchedTerms.every((term) => bodyWords.has(term))
            ? "body"
            : "title-and-body";
      const title = truncateUtf8Prefix(concept.title, limits.maxExcerptBytes);
      const inTitle = matchedField === "title";
      const excerpt = inTitle
        ? {
            ...truncateUtf8Prefix(concept.title, limits.maxExcerptBytes),
            start: 0,
          }
        : excerptWith(
            concept,
            matchedTerms.filter((term) => bodyWords.has(term)),
            limits.maxExcerptBytes,
          );
      pending.push({
        time: stamp.time,
        hit: {
          source,
          ...signals,
          title: title.value,
          titleTruncated: title.truncated,
          matchedField,
          excerpt: excerpt.value,
          ...placeOf(concept, excerpt.start),
          excerptTruncated: excerpt.truncated,
          recordedAt: stamp.recordedAt,
          recordedAtField: stamp.recordedAtField,
          candidateStatus: "unconfirmed",
          matchedTerms: Object.freeze(matchedTerms),
          matchedTermsTruncated: false,
          matchedTermCount: matchedTerms.length,
          queryTermCount: terms.length,
          titleMatchedTermCount,
        },
      });
      pending.sort(compare);
      if (pending.length > end) pending.pop();
    },
  });
  pending = pending.slice(limits.offset, end);
  let remaining = limits.maxTotalTextBytes;
  let outputTruncated = false;
  const results = scan.safeToReturn
    ? pending.map(({ hit }) => {
        const title = truncateUtf8Prefix(hit.title, remaining);
        remaining -= title.byteLength;
        const excerpt = truncateUtf8Prefix(hit.excerpt, remaining);
        remaining -= excerpt.byteLength;
        const matchedTerms: string[] = [];
        let termBytes = 0;
        for (const term of hit.matchedTerms) {
          const bytes = Buffer.byteLength(term, "utf8");
          if (bytes > remaining || termBytes + bytes > limits.maxExcerptBytes)
            break;
          matchedTerms.push(term);
          remaining -= bytes;
          termBytes += bytes;
        }
        const titleTruncated = hit.titleTruncated || title.truncated;
        const excerptTruncated = hit.excerptTruncated || excerpt.truncated;
        const matchedTermsTruncated =
          matchedTerms.length < hit.matchedTermCount;
        outputTruncated ||=
          titleTruncated || excerptTruncated || matchedTermsTruncated;
        return Object.freeze({
          ...hit,
          ...later.of(hit.source.path),
          title: title.value,
          titleTruncated,
          excerpt: excerpt.value,
          excerptTruncated,
          matchedTerms: Object.freeze(matchedTerms),
          matchedTermsTruncated,
        });
      })
    : [];
  return {
    mode: "filesystem",
    root: scan.root,
    results: Object.freeze(results),
    queryMode: "candidates",
    matching: "nfkc-lowercase-any-word-token",
    ordering: "matched-terms-desc-title-terms-desc-recorded-time-desc-path-asc",
    limit: limits.maxResults,
    matchedCount: scan.safeToReturn ? matchedCount : 0,
    rejectedConcepts: scan.rejectedConcepts,
    complete: scan.complete && scan.safeToReturn && scan.rejectedConcepts === 0,
    resultsTruncated:
      scan.safeToReturn && matchedCount > limits.offset + results.length,
    outputTruncated,
    diagnostics: scan.diagnostics,
    diagnosticsTruncated: scan.diagnosticsTruncated,
  };
}

export async function inspectConcept(
  root: string | URL,
  selector: InspectConceptSelector,
  options: InspectConceptOptions = {},
): Promise<InspectConceptResult> {
  return inspectConceptTracked(root, selector, options);
}

// Internal scope checks can retain the identities witnessed by the exact same scan.
export async function inspectConceptTracked(
  root: string | URL,
  selector: InspectConceptSelector,
  options: InspectConceptOptions,
  tracker?: PathTracker,
): Promise<InspectConceptResult> {
  validateRoot(root);
  const limits = validationLimits(options);
  const maxContentBytes = positiveLimit(
    "maxContentBytes",
    options.maxContentBytes,
    DEFAULT_MAX_INSPECT_CONTENT_BYTES,
  );
  startAt("contentOffset", options.contentOffset);
  throwIfAborted(options.signal);
  const selected = selectorValue(selector);
  if (selected === undefined) {
    return inspectFailure(
      rootLabel(root),
      "invalid-selector",
      false,
      0,
      Object.freeze([createDiagnostic("INSPECT-INPUT", "<invalid>")]),
      false,
    );
  }

  const matches: ScannedQueryConcept[] = [];
  const later = laterNotes();
  const scan = await scanVaultForQuery({
    rootPath: root,
    ...(tracker ? { tracker } : {}),
    limits,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    visit(concept) {
      later.add(concept);
      if (
        (selected.kind === "path" && concept.sourcePath === selected.value) ||
        (selected.kind === "uid" && concept.uid === selected.value)
      ) {
        if (matches.length < 2) matches.push(concept);
      }
    },
  });
  if (!scan.complete || !scan.safeToReturn) {
    return inspectFailure(
      scan.root,
      "incomplete",
      false,
      scan.rejectedConcepts,
      scan.diagnostics,
      scan.diagnosticsTruncated,
    );
  }

  const invalid =
    selected.kind === "path"
      ? scan.invalidPaths.has(selected.value)
      : scan.invalidUids.has(selected.value);
  if (matches.length > 1) {
    return inspectFailure(
      scan.root,
      "ambiguous",
      true,
      scan.rejectedConcepts,
      withDiagnostic(
        scan.diagnostics,
        createDiagnostic("INSPECT-AMBIGUOUS", "/"),
      ),
      false,
    );
  }
  const concept = matches[0];
  if (concept === undefined) {
    const reason = invalid ? "invalid-concept" : "not-found";
    return inspectFailure(
      scan.root,
      reason,
      true,
      scan.rejectedConcepts,
      invalid
        ? scan.diagnostics
        : withDiagnostic(
            scan.diagnostics,
            createDiagnostic(
              "INSPECT-NOT-FOUND",
              selected.kind === "path" ? selected.value : "/",
            ),
          ),
      false,
    );
  }

  return inspected(
    concept,
    scan,
    later,
    maxContentBytes,
    options.contentOffset,
  );
}

/**
 * The same answer for several notes, by their paths, from a single look at all notes. A damaged note stands there
 * without an answer. The whole result is missing when not all notes could be looked at.
 */
export async function inspectConcepts(
  root: string | URL,
  paths: ReadonlySet<string>,
  options: InspectConceptOptions = {},
): Promise<Map<string, InspectConceptSuccess | undefined> | undefined> {
  validateRoot(root);
  const maxContentBytes = positiveLimit(
    "maxContentBytes",
    options.maxContentBytes,
    DEFAULT_MAX_INSPECT_CONTENT_BYTES,
  );
  const matches: ScannedQueryConcept[] = [];
  const later = laterNotes();
  const scan = await scanVaultForQuery({
    rootPath: root,
    limits: validationLimits(options),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    visit(concept) {
      later.add(concept);
      if (paths.has(concept.sourcePath)) matches.push(concept);
    },
  });
  if (!scan.complete || !scan.safeToReturn) return;
  const found = new Map<string, InspectConceptSuccess | undefined>();
  for (const path of scan.invalidPaths)
    if (paths.has(path)) found.set(path, undefined);
  for (const concept of matches)
    found.set(
      concept.sourcePath,
      inspected(concept, scan, later, maxContentBytes),
    );
  return found;
}

function inspected(
  concept: ScannedQueryConcept,
  scan: VaultQueryScanResult,
  later: ReturnType<typeof laterNotes>,
  maxContentBytes: number,
  wanted?: number,
): InspectConceptSuccess {
  const { sourceBytes } = concept;
  let contentOffset = Math.min(wanted ?? 0, sourceBytes.byteLength);
  while (((sourceBytes[contentOffset] ?? 0) & 0xc0) === 0x80) contentOffset--;
  const part = truncateUtf8Prefix(
    decoder.decode(sourceBytes.subarray(contentOffset)),
    maxContentBytes,
  );
  return {
    ok: true,
    mode: "filesystem",
    root: scan.root,
    source: sourceFor(concept),
    ...signalsFor(concept),
    ...later.of(concept.sourcePath),
    sourceText: part.value,
    sourceByteLength: sourceBytes.byteLength,
    returnedByteLength: part.byteLength,
    ...(wanted === undefined ? {} : { contentOffset }),
    ...(part.truncated ? { nextOffset: contentOffset + part.byteLength } : {}),
    sourceTruncated: part.truncated,
    handling: concept.excluded ? "excluded" : "ordinary",
    rejectedConcepts: scan.rejectedConcepts,
    complete: true,
    diagnostics: scan.diagnostics,
    diagnosticsTruncated: false,
  };
}

export type {
  FilesystemConceptSignals,
  FilesystemConceptSource,
  FilesystemQueryOptions,
  FilesystemSearchFilters,
  FilesystemSearchHit,
  FilesystemRecallHit,
  RecallVaultOptions,
  RecallVaultRequest,
  RecallVaultResult,
  FilesystemSuggestionHit,
  SuggestVaultOptions,
  SuggestVaultRequest,
  SuggestVaultResult,
  FilesystemSensitivityClassification,
  InspectConceptFailure,
  InspectConceptOptions,
  InspectConceptResult,
  InspectConceptSelector,
  InspectConceptSuccess,
  SearchVaultOptions,
  SearchVaultRequest,
  SearchVaultResult,
} from "./filesystem-query-model.js";
