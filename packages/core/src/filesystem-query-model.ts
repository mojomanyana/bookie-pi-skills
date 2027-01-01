import type { ConceptSourceHash } from "./concept-mutation-model.js";
import type { VaultDiagnostic } from "./vault-diagnostics.js";

export interface FilesystemSearchFilters {
  readonly type?: string;
  readonly project?: string;
  readonly status?: string;
  readonly state?: string;
  readonly sensitivity?: string;
  readonly tag?: string;
}

export interface SearchVaultRequest {
  readonly query: string;
  readonly filters?: FilesystemSearchFilters;
}

/** Additive recall contract; searchVault retains its exact-substring semantics. */
export type RecallVaultRequest =
  | {
      readonly mode: "terms";
      readonly query: string;
      readonly filters?: FilesystemSearchFilters;
    }
  | {
      readonly mode: "recent";
      readonly query?: never;
      readonly filters?: FilesystemSearchFilters;
    };

export interface RecallVaultOptions extends SearchVaultOptions {
  /** Optional local consumer. The callback receives only a consistency probe. */
  readonly onEmptySource?: (
    current: (signal?: AbortSignal) => Promise<boolean>,
  ) => void;
}

export interface FilesystemRecallHit extends Omit<
  FilesystemSearchHit,
  "matchedField"
> {
  readonly matchedField: "title" | "body" | "title-and-body" | null;
  readonly recordedAt: string | null;
  readonly recordedAtField: "bookie.occurred_at" | "generated.at" | null;
}

export interface RecallVaultResult extends Omit<SearchVaultResult, "results"> {
  readonly results: readonly FilesystemRecallHit[];
  readonly queryMode: "terms" | "recent";
  readonly matching: "nfkc-lowercase-all-word-tokens" | "none";
  readonly ordering: "recorded-time-desc-path-asc";
  readonly limit: number;
}

/** Suggestions are a separate contract; lexical overlap never confirms identity. */
export type SuggestVaultRequest = SearchVaultRequest;
export type SuggestVaultOptions = RecallVaultOptions;

export interface FilesystemSuggestionHit extends FilesystemRecallHit {
  readonly candidateStatus: "unconfirmed";
  readonly matchedTerms: readonly string[];
  readonly matchedTermsTruncated: boolean;
  readonly matchedTermCount: number;
  readonly queryTermCount: number;
  readonly titleMatchedTermCount: number;
}

export interface SuggestVaultResult extends Omit<SearchVaultResult, "results"> {
  readonly results: readonly FilesystemSuggestionHit[];
  readonly queryMode: "candidates";
  readonly matching: "nfkc-lowercase-any-word-token";
  readonly ordering: "matched-terms-desc-title-terms-desc-recorded-time-desc-path-asc";
  readonly limit: number;
}

export type InspectConceptSelector =
  | { readonly path: string; readonly uid?: never }
  | { readonly uid: string; readonly path?: never };

export interface FilesystemQueryOptions {
  readonly maxManifestBytes?: number;
  readonly maxConceptBytes?: number;
  readonly maxYamlDepth?: number;
  readonly maxEntries?: number;
  readonly maxConcepts?: number;
  readonly maxTotalConceptBytes?: number;
  readonly maxDiagnostics?: number;
  readonly signal?: AbortSignal;
}

export interface SearchVaultOptions extends FilesystemQueryOptions {
  /** Leave out notes that a later one replaces, before counting and top-K selection. */
  readonly currentOnly?: boolean;
  /** Host-owned visibility predicate, applied before counting or top-K selection. A note that it refuses replaces none either. */
  readonly include?: (
    record: FilesystemConceptSignals & {
      readonly source: FilesystemConceptSource;
    },
  ) => boolean;
  /** Leave out this many hits of the same order: the ones that earlier pages showed. */
  readonly offset?: number;
  readonly maxResults?: number;
  readonly maxExcerptBytes?: number;
  readonly maxTotalTextBytes?: number;
}

export interface InspectConceptOptions extends FilesystemQueryOptions {
  readonly maxContentBytes?: number;
  /** Begin at this byte of the source. A number inside a character goes back to its beginning. */
  readonly contentOffset?: number;
}

export interface FilesystemConceptSource {
  readonly path: string;
  readonly state: "working-tree";
  readonly commit: null;
  readonly sourceHash: ConceptSourceHash;
}

export type FilesystemSensitivityClassification =
  "missing" | "declared" | "undeclared" | "excluded";

export interface FilesystemConceptSignals {
  readonly type: string;
  readonly uid: string;
  readonly project: string | null;
  readonly status: string;
  readonly state: string | null;
  readonly sensitivity: {
    readonly value: string | null;
    readonly classification: FilesystemSensitivityClassification;
  };
  readonly verification: "present" | "absent";
  readonly staleAfter: string | null;
  /** The later note that replaces this one. A search with `include` names only one that passes it. */
  readonly replacedBy?: string;
  readonly untrusted: true;
}

export interface FilesystemSearchHit extends FilesystemConceptSignals {
  readonly source: FilesystemConceptSource;
  readonly title: string;
  readonly titleTruncated: boolean;
  readonly matchedField: "title" | "body";
  readonly excerpt: string;
  /** Where the excerpt stands in the source, in bytes. Absent when it is the beginning of the text, or the title. */
  readonly excerptOffset?: number;
  readonly excerptTruncated: boolean;
}

export interface SearchVaultResult {
  readonly mode: "filesystem";
  readonly root: string;
  readonly results: readonly FilesystemSearchHit[];
  readonly matchedCount: number;
  readonly rejectedConcepts: number;
  readonly complete: boolean;
  readonly resultsTruncated: boolean;
  readonly outputTruncated: boolean;
  readonly diagnostics: readonly VaultDiagnostic[];
  readonly diagnosticsTruncated: boolean;
}

export interface InspectConceptSuccess extends FilesystemConceptSignals {
  readonly ok: true;
  readonly mode: "filesystem";
  readonly root: string;
  readonly source: FilesystemConceptSource;
  readonly sourceText: string;
  readonly sourceByteLength: number;
  readonly returnedByteLength: number;
  /** Where sourceText begins, in bytes. Present when a part was asked for. */
  readonly contentOffset?: number;
  /** Where the next part begins. Absent when sourceText reaches the end. */
  readonly nextOffset?: number;
  /** The source goes on behind sourceText. */
  readonly sourceTruncated: boolean;
  readonly handling: "ordinary" | "excluded";
  readonly rejectedConcepts: number;
  readonly complete: true;
  readonly diagnostics: readonly VaultDiagnostic[];
  readonly diagnosticsTruncated: false;
}

export interface InspectConceptFailure {
  readonly ok: false;
  readonly mode: "filesystem";
  readonly root: string;
  readonly reason:
    | "invalid-selector"
    | "not-found"
    | "ambiguous"
    | "invalid-concept"
    | "incomplete";
  readonly rejectedConcepts: number;
  readonly complete: boolean;
  readonly diagnostics: readonly VaultDiagnostic[];
  readonly diagnosticsTruncated: boolean;
}

export type InspectConceptResult =
  InspectConceptSuccess | InspectConceptFailure;
