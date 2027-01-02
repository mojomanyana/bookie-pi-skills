import { positiveLimit } from "./bounded-limit.js";
import {
  DEFAULT_MAX_CONCEPT_BYTES,
  DEFAULT_MAX_YAML_DEPTH,
} from "./concept-loader.js";
import { computeConceptSourceHash } from "./concept-mutation-model.js";
import type {
  FilesystemConceptSignals,
  FilesystemConceptSource,
  FilesystemQueryOptions,
} from "./filesystem-query-model.js";
import type { ValidationLimits } from "./vault-model.js";
import type { ScannedQueryConcept } from "./vault-query-scan.js";
import {
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_TOTAL_CONCEPT_BYTES,
  DEFAULT_MAX_VAULT_CONCEPTS,
  DEFAULT_MAX_VAULT_DIAGNOSTICS,
  DEFAULT_MAX_VAULT_ENTRIES,
} from "./vault-limits.js";

export function validationLimits(
  options: FilesystemQueryOptions,
): ValidationLimits {
  return {
    maxManifestBytes: positiveLimit(
      "maxManifestBytes",
      options.maxManifestBytes,
      DEFAULT_MAX_MANIFEST_BYTES,
    ),
    maxConceptBytes: positiveLimit(
      "maxConceptBytes",
      options.maxConceptBytes,
      DEFAULT_MAX_CONCEPT_BYTES,
    ),
    maxYamlDepth: positiveLimit(
      "maxYamlDepth",
      options.maxYamlDepth,
      DEFAULT_MAX_YAML_DEPTH,
    ),
    maxEntries: positiveLimit(
      "maxEntries",
      options.maxEntries,
      DEFAULT_MAX_VAULT_ENTRIES,
    ),
    maxConcepts: positiveLimit(
      "maxConcepts",
      options.maxConcepts,
      DEFAULT_MAX_VAULT_CONCEPTS,
    ),
    maxTotalConceptBytes: positiveLimit(
      "maxTotalConceptBytes",
      options.maxTotalConceptBytes,
      DEFAULT_MAX_TOTAL_CONCEPT_BYTES,
    ),
    // Query classifies resource paths from descriptors but never reads bytes.
    maxTotalResourceBytes: 1,
    maxDiagnostics: positiveLimit(
      "maxDiagnostics",
      options.maxDiagnostics,
      DEFAULT_MAX_VAULT_DIAGNOSTICS,
    ),
  };
}

export function sourceFor(
  concept: ScannedQueryConcept,
): FilesystemConceptSource {
  return Object.freeze({
    path: concept.sourcePath,
    state: "working-tree",
    commit: null,
    sourceHash: computeConceptSourceHash(concept.sourceBytes),
  });
}

/** The notes this one replaces. Only Bookie's own front matter counts, never the text of a note. */
export function replacedPaths(
  frontmatter: Readonly<Record<string, unknown>>,
): string[] {
  const bookie = frontmatter.bookie;
  const paths =
    typeof bookie === "object" && bookie !== null && "replaces" in bookie
      ? bookie.replaces
      : undefined;
  return Array.isArray(paths)
    ? paths.filter(
        (path): path is string =>
          typeof path === "string" && path.startsWith("/"),
      )
    : [];
}

/** Collects, during one scan, which note a later one replaces. */
export function laterNotes(
  include?: (
    record: FilesystemConceptSignals & {
      readonly source: FilesystemConceptSource;
    },
  ) => boolean,
) {
  const later = new Map<string, string>();
  return {
    add(concept: ScannedQueryConcept): void {
      const paths = concept.excluded ? [] : replacedPaths(concept.frontmatter);
      if (
        !paths.length ||
        (include &&
          !include({ source: sourceFor(concept), ...signalsFor(concept) }))
      )
        return;
      for (const path of paths) later.set(path, concept.sourcePath);
    },
    of(path: string): { readonly replacedBy?: string } {
      const replacedBy = later.get(path);
      return replacedBy === undefined ? {} : { replacedBy };
    },
  };
}

export function signalsFor(
  concept: ScannedQueryConcept,
): FilesystemConceptSignals {
  return {
    type: concept.type,
    uid: concept.uid,
    project: concept.project,
    status: concept.status,
    state: concept.state,
    sensitivity: Object.freeze({
      value: concept.sensitivity,
      classification: concept.sensitivityClassification,
    }),
    verification: concept.verification,
    staleAfter: concept.staleAfter,
    untrusted: true,
  };
}
