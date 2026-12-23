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
