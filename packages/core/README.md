# `pi-bookie-core`

Pure canonical-domain package for Bookie. It implements OKF/Profile lossless parsing, current-tree and Git-base validation, lifecycle/immutability policy, Evidence hashing and capture, conflict-safe atomic concept creation/amendment, bounded local filesystem query, and deterministic exact-commit JSONL export.

It must not depend on Pi, Redis, an HTTP framework, or a concrete embedding provider. Implement against [SPEC-001](../../docs/specs/001-canonical-ledger.md) and [SPEC-002](../../docs/specs/002-core-and-cli.md).

## Package identity

The public package is `pi-bookie-core` under MIT (`1.0.1`). In addition to OKF lossless parsing, validation, safe mutation, and filesystem search, `1.0` includes a fail-closed built-in `node:sqlite` FTS5 index (`sqlite-index.ts`) supporting both YAML and JSON frontmatter. `queryVaultFts` answers from it as from a new index for the given `allowedSensitivities`, whoever used the file before: it keeps only the notes of these classes. `pi-bookie` installs it automatically through an exact dependency; direct Node consumers use `import { validateVault } from "pi-bookie-core"`.

## Lossless concept loading

`loadConcept(bytes, { file, maxBytes?, maxDepth? })` validates bounded UTF-8 and a strict YAML 1.2 frontmatter envelope without filesystem access or schema policy. Success returns recursively readonly, frozen decoded frontmatter plus the untouched frontmatter, body, and complete source text while retaining parser/envelope state privately. `serializeConcept(concept)` accepts that nominally loader-owned object and returns a new byte array equal to the original source; forged or spread copies are rejected by TypeScript and throw `TypeError` at runtime rather than claiming lossless provenance.

Content failures are returned as stable `ConceptDiagnostic` values with remediation and source ranges where available; malformed content does not throw. Invalid programmer options such as non-positive or above-default limits throw `TypeError`. The default limits are exported as `DEFAULT_MAX_CONCEPT_BYTES` and `DEFAULT_MAX_YAML_DEPTH`.

## Vault validation

`await validateVault(root, options?)` resolves one explicit vault, consumes exactly one direct YAML manifest document, requires OKF 0.2 root bundle metadata, validates the packaged canonical schemas, checks CommonMark local links and current-tree profile relations, and streams exact Evidence bytes through SHA-256. With `baseRef`, it resolves one local commit from the containing non-bare Git worktree and additionally enforces tracking, Activity/Evidence exact-byte immutability, Decision retention, immutable-record target identity, and Evidence resource retention. Success exposes the resolved `baseCommit`; infrastructure or bounded-base failures emit static `GIT-BASE` and make validation incomplete.

Git-base reads require local Git 2.29+ and use bounded NUL-delimited plumbing plus exact object blobs without worktree filters. Buffered and streamed blob reads verify the Git object header/bytes against the requested SHA-1/SHA-256 ID; a content SHA-256 alone is not commit provenance. They disable configured hooks, lazy remote object fetching, alternate inherited indexes/object stores, shell interpolation, and Git replacement objects. The working tree remains the proposed tree; stage-zero ordinary index entries establish tracking but staged blob contents are not substituted. Validation never fetches, commits, pushes, or executes repository hooks.

Results expose `valid`, `complete`, `diagnosticsTruncated`, the real root, and deterministic static diagnostics. Content failures do not throw. Invalid options throw `TypeError`; cancellation consistently rejects with `AbortError`. Entry, concept, aggregate-byte, YAML-depth, CommonMark container-depth, resource, and diagnostic bounds fail closed; suspicious CommonMark container input runs in a cancellable worker with a five-second deadline. Exported caller options may only lower their corresponding defaults.

Traversal never accepts symlinks, multiply linked files, or a platform without no-follow opens: each directory/file ancestor is snapshotted with high-resolution identity metadata around enumeration or reading, and deduplicated identities are rechecked at completion. Resources are hashed incrementally without loading the entire file, and failed reads still debit streamed-byte limits. Diagnostics for parsed records assigned an excluded sensitivity class redact source and field-derived path hierarchies as `<excluded>`.

## Approved Git history

`resolveApprovedGitCommit(root, { sourceRef, approvedRef, rollbackWindow, signal? })` is the history-only primitive documented in [BK-017 approved-history ingestion evidence](../../docs/planning/evidence/BK-017.md#continuation-approved-history-ingestion--2026-09-15). Deployment supplies a full local `refs/...` name and 0–1,024 first-parent edges; zero admits only the once-resolved tip. The requested commit must be a full lowercase object ID. Each traversed raw commit is bounded to 1 MiB and hash-verified; literal first parents, not replacement/graft/shallow revision-walker state, prove ancestry. Missing objects never trigger a fetch. Success returns `sourceCommit` and `approvedTip`; failure is static `source-not-approved`, invalid configuration throws static `TypeError`, and cancellation rejects `AbortError`.

This does not validate a vault or read-only mount, authenticate clients, approve sensitivity/provider input, or authorize activation. The caller owns the deadline and must re-evaluate approval at activation. The service's isolated-ingestion wrapper adds full canonical/policy validation without changing portable core APIs.

## Approved source manifest

`readApprovedSourceManifest(root, { sourceRef, approvedRef, rollbackWindow, vaultUid, signal? })` proves approved history, then reads only that commit's bounded ordinary `bookie.yaml` blob. It checks blob size/hash, strict UTF-8/YAML (65,536 bytes/depth 64), the profile schema, and expected vault UID. Success returns frozen `sourceCommit`, `approvedTip`, `objectFormat`, repository-relative `vaultScope`, and `manifest: { vaultUid, profile, hash, sensitivityClasses }`. Relative paths and mutable URL/request inputs are captured before asynchronous work. Failures are static `source-not-approved` or `manifest-unavailable`; malformed requests throw static `TypeError`, cancellation rejects `AbortError`.

This is **metadata only**: it does not read concept/resource contents, validate the complete vault, return corpus counts/build IDs, grant indexing permission, or prove read-only mounts. Neither Git/network writes nor external service/provider calls are introduced.

After building, try the synthetic success/error/boundary tests:

```bash
node --test packages/core/test/approved-source-manifest.test.mjs
```

See [SPEC-002 metadata-only source preflight](../../docs/specs/002-core-and-cli.md#bk-017-metadata-only-source-preflight) and [ADR-0011](../../docs/architecture/decisions/0011-bounded-rebuild-admission.md#2-bounded-admission-before-any-expensive-corpus-preparation) for the precise boundary and admission contract.

## Safe concept mutation

`createConcept(root, request, options?)` writes one complete schema-valid profile concept to an absent canonical vault-relative path. `amendConcept(root, request, options?)` applies non-overlapping set/remove paths to the retained private YAML Document and optionally replaces the exact body text. Amend requires the `sha256:...` token returned by `computeConceptSourceHash()` over the bytes previously read, preserves stable type/profile/UID identity, checks again immediately before publication, and returns an observable conflict instead of overwriting a changed source.

Both operations reject host-absolute, traversal, encoded, reserved, manifest-excluded, symlink, hardlink, missing-parent, invalid schema, disallowed type, and duplicate-UID cases before publication. They stage a flushed exclusive temporary file beside the target and rename it atomically only after rechecking the parent chain and target. A semantic no-op keeps the original inode and bytes. Success reports the changed bundle path and resulting exact source hash; content and filesystem failures return static structured diagnostics plus any canonical path that may already have published, invalid limits throw `TypeError`, and cancellation rejects with `AbortError` before publication.

Core serializes its mutations per real vault root. Pi callers must also pass `runExclusive: (path, mutation) => withFileMutationQueue(path, mutation)` so the complete read/validate/stage/replace window shares Pi's target-file queue. Core does not import Pi, invoke Git, use the network, generate UIDs/timestamps, or claim multi-file relation validity; run `validateVault()` after a related mutation set.

Policy-bearing `createConceptWithPolicy()` / `amendConceptWithPolicy()` return `ConceptPolicyMutationResult`. Narrow `result.ok` then `result.redacted === true`: that explicit excluded-success variant has only operation/outcome, redacted paths and empty diagnostics, never current/previous hashes, identity or byte lengths (including unchanged results and sensitivity transitions). Ordinary success still requires an exact `sourceHash`; low-level policy-neutral mutation contracts are unchanged. A rollback disables affected writes rather than restoring leakage. See [BK-027 evidence](../../docs/planning/evidence/BK-027.md).

## Evidence capture

`captureEvidence(root, request, options?)` accepts an explicit local source, absent descriptor and resource paths, a complete Evidence frontmatter candidate without `resource` or `bookie.sha256`, and exact body text. It streams the source into a same-directory temporary beneath a configured evidence root, enforces manifest and optional lower byte limits, hashes and reopens the staged bytes, inserts the verified resource path/digest, schema- and UID-validates the descriptor, then stages both files under the full mutation coordinator window.

Absent targets publish with atomic no-replace semantics. The resource file and directory are flushed before descriptor publication, and the descriptor directory is flushed before success. Success reports both changed paths, exact descriptor source hash, resource SHA-256, and byte count. Cancellation before resource publication cleans both temporaries. After the resource becomes durable, a descriptor conflict or I/O uncertainty leaves an explicit orphan rather than risking check-then-unlink deletion of another writer's file; failure `changedPaths` identifies every canonical path that may exist. Capture does not infer identity, timestamps, media type, project, support links, actor, or body and never invokes Git or the network.

## Filesystem query

`suggestVault(root, { query, filters? }, options?)` returns unconfirmed candidates sharing at least one normalized complete query word. It reuses the bounded validated scanner, applies host visibility before counts/ranking, and orders by matched-word count, title matches, recorded time and path. Results retain exact source references, bounded parts of the source, actual matched words and explicit clipping. A page has 10 results, at most 50; `offset` gives the next ones. This is lexical overlap, not synonym search or semantic confidence; callers confirm the intended record and exact-read its current contents before relying on it. `searchVault` and `recallVault` contracts remain unchanged.

`recallVault(root, { mode: "terms", query, filters? } | { mode: "recent", filters? }, options?)` is a separate bounded lexical recall API. It uses NFKC/lowercase Unicode letter/number tokens, requiring all distinct query tokens across title and body without stemming or synonyms. Recent mode accepts no query. Results sort by `bookie.occurred_at`, falling back to `generated.at`, descending; missing/unusable timestamps come last and canonical path breaks equal-time ties. A page has 10 results, at most 50; `offset` gives the next ones. The optional host-owned `include` callback filters validated concept signals before counts and top-K selection; the caller still owns current disclosure authority. Exact parts of the source, timestamp provenance, visible match count, limit, scan completeness, result cap and text truncation remain explicit. This additive API does not change `searchVault`, and requires a new core release before a published extension can depend on it.

`searchVault(root, { query, filters? }, options?)` scans one safe working-tree snapshot for a case-sensitive exact Unicode substring in schema-valid Bookie titles and Markdown bodies. Type, project, lifecycle status, workflow state, sensitivity, and tag filters use exact decoded equality. Results are deterministic by canonical path and identify filesystem mode, working-tree state, a null commit, exact source hash, declared verification/freshness signals, and untrusted handling. Result count, per-hit title/excerpt bytes, aggregate returned text, traversal, parsing, aggregate input, diagnostics, and cancellation are bounded and independently disclose incompleteness or truncation. `offset` leaves out the hits that earlier pages showed. `include` works as in `recallVault`: a note that it refuses is neither returned nor counted, and replaces no other. In a long note the excerpt shows the place of the match, and `excerptOffset` says where it stands in the source.

Search omits every record assigned a manifest-excluded sensitivity class from hits, matched counts, and truncation decisions. Missing and undeclared classes remain labelled local-only data and gain no provider/index/export eligibility. Generic OKF remains valid content but is outside this first Bookie-profile query API.

`inspectConcept(root, { path } | { uid }, options?)` resolves one exact schema-valid Bookie record without fallback or fuzzy matching. It returns an exact UTF-8 part of the source, full/returned byte counts, the complete-source hash, and explicit truncation. The part begins at `contentOffset`; `nextOffset` names the place of the next one. `inspectConcepts(root, paths, options?)` gives the same for several paths from one scan. Exact inspection may return excluded content with `handling: "excluded"`; callers must not log, index, checkpoint, or export it. Ambiguous UIDs, malformed selectors, invalid concepts, missing targets, bounds, and raced snapshots return no source text. Query APIs never invoke Git, Redis, Pi, a network service, commit, push, or process exit.

## Shared secret heuristic

`containsDetectedSecret(value: unknown): boolean` exposes the existing deterministic local signatures for already-decoded data. Service projection uses the same policy on final transformed fields, without duplicating signatures or enabling unchecked indexing. This heuristic is not source authorization, a complete secret classifier or a safe inspector for hostile executable objects; callers retain validation, sensitivity and isolation duties.

It knows the keys of AWS, GitHub, GitLab, npm, PyPI, Hugging Face, SendGrid, OpenAI, Slack, Stripe and Google, private keys, signed web tokens, signed addresses, webhook addresses, addresses with a password in them, and a value after a name such as password, API key or token. Notes about these things pass: `max_tokens: 4096`, "Refresh token: rotated every 30 days", "API key: read from OPENAI_API_KEY". A single unknown word after such a name (`password: pineapple`) counts as a secret, but in a call without quotation marks (`connect(password=pineapple)`) it passes, because it cannot be told from the name of a variable. A long random string without a name is recognised only in one sentence with a word such as key, token or password, or below a title that has one; elsewhere it may be an id. An id that says so itself (`msg_…`, `run_…`) passes there too, and so does the public address of a contract (`0x` and 40 digits). The patterns do not find every password: a random one made of all signs of the keyboard may look like code.

## Canonical JSONL export

`exportCanonicalJsonl(root, { sourceRef, write }, options?)` resolves one local ref once, reads and completely validates only the exact commit's Git objects, and sends UID-sorted canonical JSONL 1.0 lines sequentially to the caller's byte sink. It never mixes worktree/index bytes into commit provenance, fetches, runs hooks or filters, writes canonical files, commits, pushes, or calls a network service. Success reports the resolved commit, selected secret policy, record/byte counts, exact output SHA-256, and `sourceManifest` (vault UID, profile, exact manifest-blob SHA-256, and declared sensitivity classes). Manifest metadata is read from the same validated Git commit, not the working tree, and does not alter JSONL lines.

Each line contains stable identity, canonical path, exact concept-blob hash, complete decoded frontmatter including unknown extensions, and exact Markdown body. Recursive object keys are deterministic; arrays and accepted scalar/date/empty values retain their semantics. Source traversal, parsing, Evidence hashing, diagnostics, output, and cancellation are bounded before the sink is invoked.

Declared excluded records are validated but omitted. Missing/undeclared sensitivity or any included canonical field that exposes an excluded UID or path fails before output with static redaction. Policy also checks decoded Markdown headings and link destinations so entity decoding or inline formatting cannot introduce excluded identities or detected secrets into a later projection; canonical Markdown bytes remain unchanged. Secret detection is optional but defaults to `secretPolicy: "reject-detected"`; fixed local high-confidence signatures fail with static `EXPORT-SECRET` before output. The explicit `"allow-unchecked"` policy skips only that heuristic, is reported in the result, and never weakens sensitivity rules. Invalid, incomplete, or oversized snapshots likewise invoke the sink zero times. Once output starts, cancellation or a sink failure can leave a caller-owned prefix; discard it. File callers must stage privately and publish only after success.

The package declares Node `>=24`; `npm pack` builds code, declarations, and canonical schema assets from a clean source checkout. `npm run benchmark:vault --workspace pi-bookie-core -- 50000`, `npm run benchmark:query --workspace pi-bookie-core -- 50000`, and `npm run benchmark:export --workspace pi-bookie-core -- 50000` reproduce the bounded scale probes. Append `mixed` to the export benchmark to alternate included and excluded records at the same scale.

`prepareCanonicalExport(root, {project, selectors, commit, maxBytes?}, {binding, signal?})`
returns bounded complete selected canonical JSONL using `exportCanonicalJsonl`
and the same current historical-disclosure policy as prepared context. Unlike
`prepareContext`, its output includes complete record frontmatter and never
truncates a record. It exposes only a selected-record artifact, not the underlying
whole-vault validation receipt. Limits are 200 explicit paths and 1 MiB of UTF-8 text;
current suppression/exclusion identities are checked across decoded metadata and
body text. It neither writes an artifact file nor authorizes model disclosure;
the Pi consumer separately enforces trusted project/classes/destination and replay.
