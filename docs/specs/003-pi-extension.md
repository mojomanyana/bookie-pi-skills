# SPEC-003: Pi extension

## BK-059 · Automatic reminder paths for pi-bookie 1.4.3

Under ADR-0016, ADR-0020 and REQ-014/025/034, present each indexed
note path with a single vault-root slash and forward separators. Both prompt
forms must supply a selector that can be read verbatim by `bookie_read`.
Only the excerpt may be clipped to fit the prompt budget. Skip references that
cannot fit intact. Keep index keys, stored notes and reader validation unchanged.

## Stable result history — BK-057, prepared for pi-bookie 1.4.2

Keep at most 64 live results, eight before [ADR-0032](../architecture/decisions/0032-limits-for-faults.md). On overflow, retire the oldest results of previous user requests, up to half of the limit. If all of them belong to the active request, retire only the oldest. Earlier retirement can require another authorized read. Retired bodies use the existing reference-only representation. Revalidation, reset and disclosure rules remain in force. The acceptance check compares successive requests with stable permissions. Provider cache hits remain outside Bookie's control.

## Lean memory-readiness guidance — BK-056, prepared for pi-bookie 1.4.0

Per [ADR-0026](../architecture/decisions/0026-lean-memory-readiness-guidance.md), the guidance Bookie adds to each model request while managed project memory is ready keeps only per-turn rules: saved notes are history and checked against the current files and request, a decision or fact worth keeping is saved once, without personal or secret data, and a correction names the corrected notes in `replaces`. Until 1.6.0-v4.2 it also covered delivery saves, read-back, recap lookup and a pointer to the `bookie-continuity` skill. Field limits and usage stay in the tool declarations. A `bookie_search` result whose matches carry choice metadata adds a fixed `choiceInterpretation`. On hosts with structured prompt sections the guidance is the `bookie_memory` section instead of a forced prompt; a host without sections, or a prompt another handler already forced, receives it as appended text. See [BK-056 evidence](../planning/evidence/BK-056.md).

## Lean tool declarations — BK-055, released in pi-bookie 1.3.0

Per [ADR-0025](../architecture/decisions/0025-contextual-tool-declarations.md), `bookie_search` and `bookie_remember` are declared from the first model request. `bookie_read` follows with the first project reminder or a non-error `bookie_search` result. `bookie_checkpoint`, `bookie_reference_read`, `bookie_task_history` and `bookie_propose_memory` remain registered with deferred exposure and callable by other tools, and are declared once a prompt or tool result names them, one of them runs as a nested call, or the current branch already shows one of these. Until 1.6.0-v4.2 `bookie_read` and `bookie_checkpoint` were declared from the start, and a lookup also declared the reference and task-history tools. Activation only adds tools. `PI_BOOKIE_EAGER_TOOLS=1` declares all seven from the start; `PI_BOOKIE_DEFER_TOOLS=1` declares none. Tool descriptions omit limits the schema states; runtime validation and its fixed error text remain authoritative. See [BK-055 evidence](../planning/evidence/BK-055.md).

## Explicit choice correction — BK-054, not released

Per [ADR-0023](../architecture/decisions/0023-explicit-choice-reclassification.md), an optional authenticated dashboard action can mark one exact saved item as **Not a separate decision**. An append-only, revision-bound classification removes that row from Open choices while preserving its source, all other questions and real answers. Model recall exposes separate `choiceDisposition` metadata; it never fabricates a `choiceResolution` answer. Unknown or conflicting state stays explicit. Older hosts retain existing choice controls, and historical labels are not filtered using language heuristics. See [BK-054 evidence](../planning/evidence/BK-054.md).

## Moved-folder re-attach — BK-052, not released

[ADR-0022](../architecture/decisions/0022-reattach-moved-project-memory.md) adds the human-only `/bookie-reattach` command (REQ-035). Each managed open records the folder's real path, directory identity and Git `HEAD`/prefix beside the sealed binding, outside the canonical vault; lookup never depends on it, a failed Git probe keeps the recorded commit, and the command uses a record only when the binding's key is the hash of the record's own path and identity. The command needs the interactive terminal, a trusted folder and an idle session (trust and idleness are re-checked before the commit), and refuses when this folder's memory is anything but the byte-exact automatic seed with no recall controls or registrations. It offers only other bound memories whose recorded folder is gone from its path (missing, a different folder there now, or the path now leading to this folder under another name) and that have evidence: the recorded commit is an ancestor of, or equal to, the current `HEAD` at the same repository prefix, or the directory identity is this folder's. A recorded commit Git does not confirm excludes the candidate; a memory without evidence is never offered. Memories not offered are listed with a reason when their folder is gone or when they are related copies; unrelated live projects are not listed. The terminal shows old and new paths, why the earlier folder counts as gone, evidence (including that clones and forks with the same history also match), note/open-choice counts and times, and that with Pi Daddy Auto the model can recall the attached notes; anything but yes changes nothing. Re-binding uses the creation primitives under an exclusive store lock with one atomic commit rename. Each run first removes, under the lock, the temporary links, pending bindings (with any mapping linked to one) and superseded earlier mappings an interrupted run can leave, so a crash at any step after the lock is recovered by the next run once a leftover lock is removed by hand; the move is appended to the location record. It is never registered as a tool, appears in no model-facing text, never runs at session start and grants no new capture or disclosure authority. Memories saved before location records existed cannot be matched (OQ-016).

## Scoped dashboard contents — BK-049 delivered in 0.6.0

[ADR-0019](../architecture/decisions/0019-dashboard-memory-inventory.md) adds an optional capability-negotiated note inventory and generic authorized refresh callback. Inventory uses current-project visible Activity notes, bounded titles/source summaries and honest complete or partial counts; empty is distinct from denied or unknown. Callback results are returned to the host for timeout/generation acceptance, never published inside the callback. Existing contribution slots and saved-choice controls remain unchanged; older hosts receive only legacy payloads. The separate terminal-local ticket preserves current owner, trust, Auto, class/exclusion, suppression and disabled-state checks without resolving provider credentials; model-facing and choice-control disclosure retain their destination checks. No provider/JEV/network call, new memory write or canonical migration is added. [BK-049 evidence](../planning/evidence/BK-049.md) records local verification; [public delivery](../planning/evidence/public-delivery-0.6.0.md) verifies pi-bookie 0.6.0.

## Resume scope and immediate-save locators — BK-050 delivered in 0.6.0

[ADR-0020](../architecture/decisions/0020-resume-scope-and-save-receipts.md) clarifies historical memory versus current authorized task scope, while preserving current prerequisites, permissions and explicit stop conditions. Immediate successful `bookie_remember` replies retain status and add `readBack` with the existing `bookie_read` selector/value parameters for that exact note. Saved status and the locator do not mean read-back was performed; execute a separate authorized read when requested or needed. Already-saved retries name the same target. Pending final-reply delivery and failed/withheld operations supply no confirmed locator. Existing disclosure, context replay and core 0.3.0 contracts remain unchanged. [BK-050 evidence](../planning/evidence/BK-050.md) records local qualification; [public delivery](../planning/evidence/public-delivery-0.6.0.md) verifies pi-bookie 0.6.0.

## Confirmable candidate recall — BK-048 delivered in 0.5.0

[ADR-0018](../architecture/decisions/0018-confirmable-lexical-candidates.md) adds a separate `suggestVault` core API and explicit managed-only `bookie_search` candidate mode. Existing strict search, recent and exact semantics are unchanged. Candidates use partial normalized word overlap, ranked by matched-term count, title matches, recorded time and path. They retain exact source references, are explicitly unconfirmed, and require exact reading after user selection. Current scope and visibility precede counts/ranking; all existing scan and output limits remain explicit. A complete managed term search with zero matches supplies a static candidate/shorter-term next step. No lookup failure proves empty history, no candidate selection writes a decision, and no provider/JEV/service call is added. The paired pi-bookie 0.5.0/core 0.3.0 release is recorded in [public delivery](../planning/evidence/public-delivery-0.5.0.md).

## Managed recall addition — BK-047

Follow [ADR-0017](../architecture/decisions/0017-managed-lexical-recall.md) for managed project search: all NFKC/lowercase Unicode word tokens must match title/body, regardless of order. `bookie_search` defaults to that behavior only for trusted managed memory. Explicit `mode=recent` takes no query and returns recent notes; explicit `mode=exact` retains literal case-sensitive search. Manually selected vaults retain exact search by default and reject recent mode. Managed results default to ten, allow 1–50, sort by recorded occurrence/generated time descending with canonical-path ties, and apply the current visibility policy before count/top-K selection. Report matching, ordering, limit, visible count, scan completeness, result truncation and text truncation. Do not expose global counts. Current authority and choice-resolution checks still guard output. This additive core-dependent candidate is not released merely because its source is present; package pins must be updated together at delivery.

Since 1.6.0-v4.3 `bookie_search` offers the model the modes `search`, `candidates` and `recent`, without a vault path or filters. `exact` and `timeline` (BK-067) are no longer offered. A `limit` above 50 gives a page of 50, and `offset` leads to the next page ([ADR-0032](../architecture/decisions/0032-limits-for-faults.md)).

## Status

In progress — packaged read, filesystem-search, validation, approved create/amend and structured checkpoint/pre-compaction workflows through BK-015 are merged. Subsequent BK-026/027/028 queue/result/request safety corrections merged in [PR #30](https://github.com/mojomanyana/bookie-pi-skills/pull/30) with successful matching PR and [merged-main CI](https://github.com/mojomanyana/bookie-pi-skills/actions/runs/40872106782); all three are Done. Earlier verification did not establish these repaired boundaries. BK-030–037 are delivered in the public 0.1.0 local-ledger packages through PR #42, with matching CI, tag and archive verification recorded in [delivery evidence](../planning/evidence/public-delivery-0.1.0.md). Service retrieval and remaining human/configuration commands remain later work. BK-038 is delivered in the 0.1.1 instruction-only Pi maintenance release through PR #43, with matching CI and exact archive verification recorded in [0.1.1 delivery](../planning/evidence/public-delivery-0.1.1.md).

Owner: unassigned  
Target release: 0.1  
Depends on: SPEC-002, [ADR-0009](../architecture/decisions/0009-structured-checkpoint-preparation.md), Pi extension/package APIs

## Package distribution

[ADR-0015](../architecture/decisions/0015-public-package-names.md) names the public Pi package `pi-bookie` at MIT0.1.0, with the exact automatic runtime dependency `pi-bookie-core: 0.1.0`. Keep `pi.extensions: ["./src/index.ts"]`, host Pi peer dependencies and existing tool/event names. The current Pi release installs with `pi install npm:pi-bookie@0.1.2`; local/Git installation remains supported. ADR-0015's dated maintenance clarification permits Pi 0.1.1 with core 0.1.0 unchanged; exact paired package qualification and publication are recorded in the 0.1.1 delivery evidence. The root, CLI and service remain private. Renaming does not deliver unfinished service work or import earlier archive qualification.

The public Pi archive includes a root CHANGELOG.md with headings matching the package version. Pi 1.5+ may display newer entries at the next fresh launch; first observation establishes a baseline. This packaging metadata changes no memory or permission behavior.

## Shared local task history — BK-057 candidate

[ADR-0024](../architecture/decisions/0024-local-task-history.md) specifies scoped current-task queries, authorized observation capture, working-file checkpoints, separate local Git storage, explicit task selection and portable historical bundles. This implementation awaits the consolidated regression checks and has no release verdict.

## Goal

Provide a distributable Pi package that exposes safe Bookie read, search, write, checkpoint, validate, and export workflows while keeping canonical rules in core and requiring approval for durable capture.

## Non-goals

- Automatic memory promotion after every turn.
- Automatic commits or pushes.
- Owning Redis indexing logic.
- Full transcript archival.
- Complex TUI dashboards in the first release.

## Requirements

1. Register these stable tools: `bookie_read`, `bookie_search`, `bookie_write`, `bookie_checkpoint`, `bookie_validate`, and `bookie_export`.
2. Register human commands for capture, checkpoint, search, validation, status, and export, plus the terminal-only `/bookie-reattach` for moved managed memory (ADR-0022).
3. Resolve configuration only after project trust and support a vault outside the current code repository.
4. Use Pi's `StringEnum` for string enum schemas and strict TypeBox inputs.
5. Queue the complete mutation window with Pi's file mutation queue using the resolved absolute path.
6. Throw actionable errors so failed tools are marked failed; never return error-looking successful content.
7. Enforce Pi output limits, save bounded details only, and disclose truncation.
8. Offer a checkpoint before compaction only when UI is available; compaction must continue if the user declines or no UI exists.
9. Never write a checkpoint from `agent_end` or `agent_settled` without explicit approval.
10. Label local and service fallback modes and include source/trust/freshness metadata.
11. Start clients/watchers on session start or demand and close them idempotently at session shutdown.
12. Package runtime dependencies correctly and expose skills only when they add workflow knowledge beyond tool descriptions.

## Tool behavior

- `bookie_read`: resolve UID/path and return bounded canonical content plus metadata.
- `bookie_search`: search local overlay and optional service; expose mode and score sources.
- `bookie_write`: create/amend/supersede/archive using typed actions; no generic arbitrary-file write. Activity create/amend is rejected here and routes exclusively through `bookie_checkpoint`'s structured preparation boundary.
- `bookie_checkpoint`: prepare a deterministic preview from complete caller-supplied Activity metadata and structured sensitivity-labelled fragments through core. It either writes immediately after trusted UI approval or applicable session-scoped capture permission or stages the already-prepared request for cancellable confirmation at the next compaction event.
- `bookie_validate`: validate selected files or vault, optionally against a base ref.
- `bookie_export`: produce a dry-run or local artifact; external destination execution belongs to SPEC-005.

`bookie_write` serializes the explicit hash-free `redacted: true` policy-success variant for excluded create/amend/unchanged and sensitivity transitions. It emits neither current/previous source hashes nor identity/size fields. Included successes and low-level core hashes remain unchanged. Rollback disables affected writes rather than returning the old leaky shape; see [SPEC-002's result union](002-core-and-cli.md#pre-write-secret-policy).

BK-030 replaces model-selectable approval with trusted host authority. Write/checkpoint tool arguments cannot assert approval. Ordinary create/amend and immediate checkpoints require Pi UI confirmation of the canonical vault identity and exact request/prepared snapshot. Non-interactive calls fail closed without applicable standing capture permission. Confirmation is invalid after session replacement or cancellation; queued publication rechecks the bound vault identity.

The human-only `/bookie-capture` command can grant or revoke routine capture for this session into one explicitly selected canonical vault and Project revision. It permits structured Activity checkpoints with declared, non-excluded `public`/`internal` metadata/fragments, including the evidence-reference section, and no other mutation. A changed project or vault identity, revocation, reload, fork, switch or shutdown invalidates permission. No policy is inherited by children or restored from model/tool arguments. This is local write permission, not provider disclosure, personal-data consent, sharing or training permission. Class labels are assertions, not semantic personal-data detection. Other classes and concept changes continue to require request-specific confirmation.

Cooperating core/Pi writers serialize per canonical vault under an exclusive filesystem lock covering revision validation and publication; expectedSourceHash remains the revision token. Contention waits are bounded and abortable. Success releases the exact owned lock; interruption can leave a lock and next writers fail closed. There is no automatic lease expiry or lock stealing. Recovery requires the operator to stop all writers, verify the recorded owner is no longer running and remove only that vault's retained lock. This narrower cooperation guarantee does not address hostile filesystem actors or enable deferred CLI writes. See ADR-0012.

Per ADR-0009, checkpoint preparation accepts no raw transcript and generates no path, UID, project, actor, timestamp, or sensitivity. The required fragment sections are outcome, changed artifacts, decisions, evidence, validation, unresolved work, and next action; source session is optional. Core validates sensitivity labels against the manifest, rejects missing/undeclared classes and detected secrets, omits complete excluded fragments before preview, and renders a bounded body behind an opaque prepared-publication value detached from publicly returned data. BK-030 confirmation identifies the canonical vault, selected Project, target and digest of filtered input. It never displays external request-file paths. Credential-shaped vault paths are rejected before confirmation. `createCheckpointWithPolicy()` rechecks the prepared vault/target/parent identities and complete manifest hash inside the queued mutation and reloads that manifest again after temporary staging before creating the Activity. A staged checkpoint is session-local and is discarded at shutdown. Only one draft slot may be preparing, pending, confirming, or publishing; reservation occurs before request-file I/O, and further sequential or concurrent staging attempts fail statically until the slot is released. A confirmation that would exceed Pi's byte or line limit is rejected rather than truncated.

## Request-file boundary

Write and immediate/staged checkpoint requests open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` before descriptor validation; missing platform flags fail closed. Only singly linked regular descriptors of at most 8,000,000 bytes are read. The reader probes one extra byte, checks descriptor mode/link/device/inode/size/mtime/ctime and complete byte count, then fatally decodes UTF-8 and parses JSON. FIFOs (including substitution immediately before open), symlinks, hardlinks, directories, unstable/oversized/malformed input fail statically without publication. Request cancellation is a static `AbortError`, never a caller-supplied reason; checks follow final descriptor stat and successful close and precede approval, so cancellation during asynchronous finalization cannot escape as a usable snapshot or enter confirmation. The same static cancellation boundary wraps write/checkpoint dialogs whether the host resolves or rejects on abort; an arbitrary abort reason never replaces the static cancellation error. A failed checkpoint attempt releases its reservation before settlement so a subsequent valid checkpoint can proceed; no lifecycle writer or transcript capture is added. See [BK-028 evidence](../planning/evidence/BK-028.md).

## Host runtime packaging

Both root-Git and local-subpackage manifests select the TypeScript `src/index.ts` entry so Pi's real loader maps host imports before executing them. Compiled extension code stays in the local build for development and tests. The npm archive keeps only `dist/checkpoint-metadata.js` and its declaration beside the Pi sources and skills. A compiled Pi entry can bypass host mapping through physical development dependencies. Pi packages are `*` peers, as Pi's packaging guide asks, never production dependencies; the supported API is the one of Pi 1.9.0, which `package.json` pins for development and CI. Git prepare builds the host-independent core and schemas without installing a private Pi runtime. Real-loader tests use a separate physical host, hold its target queue after synchronized approval, verify no publication, release and verify create/checkpoint completion or stale-amend conflict. BK-026 is Done with PR #30 merge/CI evidence, not a specification completion claim; the development/typecheck baseline then was Pi 0.85.1. BK-030 additionally passes seven model-free real-loader cases against an existing Pi 1.4.0 installation, covering both package entries and create/amend/checkpoint queue behavior; live interactive/provider acceptance is not established by those cases.

## Acceptance criteria

- The package installs from a local path and Git source using Pi package conventions.
- All six tools load, advertise accurate descriptions, and call core rather than duplicate policy.
- Mutation tests prove serialization through the file mutation queue.
- Checkpoint preview/confirm/write succeeds in TUI and refuses ambiguous approval in print/JSON mode.
- Declining or cancelling a checkpoint writes nothing and does not cancel compaction; no-UI compaction also continues without reading or writing a draft.
- A mixed-sensitivity checkpoint retains included context but omits excluded UIDs, paths, and marker content from its preview, written Activity, diagnostics, and logs.
- No lifecycle hook creates canonical files during ordinary agent completion.
- Service outage returns labelled local fallback results; total retrieval failure throws or returns an explicit failed/degraded contract rather than an empty success.
- Tool outputs truncate at documented byte/line limits and point to a retrievable full artifact where appropriate.
- Session shutdown releases all resources and remains safe when called twice.
- Source inspection confirms no commit or push invocation exists.
- `/bookie-reattach` re-attaches a moved folder's memory only after terminal confirmation, refuses without the terminal, trust or an idle session or with saved memory present, offers only memories with Git or same-folder evidence whose bound location record names a folder gone from its path, excludes existing old folders and contradicting Git history, recovers from a crash at any step on the next run, and appears in no tool or model-facing text.

## Test strategy

- Extension registration tests with a fake Pi API.
- Tool contract tests against temporary example vaults.
- Parallel mutation test that would lose an update without queueing.
- TUI, RPC/print, cancellation, decline, service-failure, and output-boundary tests.
- Mixed-sensitivity checkpoint tests capture preview output, Activity bytes, diagnostics, and notifications, proving included content remains and excluded identifiers/content do not.
- Preparation tests cover required sections, missing/undeclared classes, excluded Activity classification, detected secrets, input/output bounds, cancellation, and manifest snapshot changes. Hook tests cover a staged write, decline, cancellation, no UI, no staged draft, shutdown cleanup, and absence of `agent_end`/`agent_settled` writers.
- Package smoke test through `pi -e` or local package installation in CI where Pi is available.
- Static test denying `git commit`, `git push`, credential logging, and writes outside core mutation APIs.

## Dependencies

- [SPEC-002](002-core-and-cli.md)
- [Pi package architecture](../architecture/overview.md#pi-extension)
- Installed Pi documentation: `docs/extensions.md`, `docs/packages.md`, and `docs/skills.md`

## Delivery notes

Begin with read, local search, validate, and explicit create. Add checkpoint only after the Activity schema and session-context redaction policy are verified. Keep initial rendering compact and use default Pi rendering unless a proven usability problem requires customization.

### BK-051: next actions without unnecessary user choices

Per ADR-0021, `bookie_remember` may retain a short `nextAction` in the existing Activity Next action section. It creates no choice row or permission request. An `openChoice` remains a concrete unresolved user-owned decision; pending work already authorized in the current conversation belongs in `nextAction`. Preserve original choice answers, unresolved choices, old-note identities, source and disclosure boundaries. Explicit tool input is not reclassified through question-text heuristics. Bounded input correction must distinguish an input rejected before saving from a write with uncertain confirmation. [BK-051 evidence](../planning/evidence/BK-051.md) records passed local and native-host checks plus implementation-head CI; no live model-compliance claim follows from those fixtures.

## BK-031 returning-output integration (released in 0.1.0)

The Pi adapter owns trusted destination/policy selection independently of save permission. Guard read/search, validation metadata, write results and checkpoint previews before model-visible return. The actual current Pi provider/model/endpoint, selected vault/Project and allowed declared classes come from trusted host/UI state, never tool parameters. Core scope/context metadata helps enforce this boundary but is not authority. Static withheld results must not imply that mutation failed after it succeeded. Optional producer-reference synchronization uses trusted producer lookup and exact scoped references; it never reruns original work. No history-confined provider guarantee, new live disclosure choice or child inheritance is inferred.

### BK-032 bounded no-shell consumers

Add `bookie_context_prepare`, `bookie_context_read` (read or revalidate), and `bookie_reference_read`. Scope and destination come from `/bookie-context`; exact source selectors and registered reference IDs are only data selectors. Preserve compact source manifests on the active Pi branch, cap retained live bundles and full serialized results, and emit no automatic source-body restoration. A source edit, suppression, lost producer, absent grant, owner change or destination change prevents stale output. Expose the same guarded resolver via an optional owner-bound `bookie:resolve:v1` event with final `assertCurrent` callback. Independent consumers must resolve every required input before a verdict.

Retained producer body permission is separate from reference registration and ordinary class permission. Trusted UI or exact in-process body authorization is required; no-UI model calls default to denied. Output text is untrusted and bounded, with explicit truncation; missing final data does not become a complete result. Backward metadata-only capture remains unchanged.

BK-032 restoration keeps only opaque SHA-shaped bundle/registration handles and fixed part labels in old Bookie tool results; paths and bodies are withheld. The manifest remains in a bounded custom session entry, and reprepare requires its presence on the active branch plus fresh current disclosure. When composing several retained outputs, a generation change or failed aggregate recheck withholds all Bookie bodies in that context. A context with only one successfully validated result performs its complete currentness check once; every new context request validates again. Multiple successful results retain aggregate replay after asynchronous collection. A later failed validator or lifecycle change still withholds all Bookie bodies, including earlier successful results. Legacy same-session read/search observations are historical and scope/control/destination-checked rather than content-rescanned; exact current-source assurance belongs to prepared-context consumers. External edits are not frozen atomically, and assistant prose/compaction copies remain outside this filter boundary.


## BK-033: scoped work-map consumer (released in 0.1.0)

`/bookie-work` selects one included work-map Document and plan from the current `/bookie-context` scope using trusted UI. The selection is session-local and resets on session/tree/model changes. `/bookie-work off` clears it. Selection grants no write, execution or acceptance authority. `bookie_work` returns a bounded projection for selected Task UIDs and their prerequisite closure, with current exact references and separate alignment, output, judgment and runtime dimensions. Unknown/missing owners remain explicit; no runtime observation comes from model tool arguments. Host adapters connect through a bounded optional event, and successful observations include an in-process currentness callback.

Writes remain ordinary approved Document create/amend operations; a core validator/renderer checks the versioned work-map body before it is persisted. Existing selected exact context references provide the lesson input for Harness improvement proposals. No new background task, automatic skill deployment, canonical type, provider call or global index is introduced.

Acceptance covers shared tasks across plans, acyclic hard prerequisites, selective task revision reuse, current output/judgment matching, absent owner behavior, blocked continuation, source/control/destination revocation and expected-revision write conflicts. BK-032 and this dependent increment were delivered together in PR #42 and public 0.1.0. Original local implementation evidence retains its historical scope; current delivery is recorded separately.

### BK-033 operational use and boundaries

The shortest current path is: call `bookie_work` with `action: schema` for bounded public authoring help (its synthetic example passes the actual validator); select the canonical vault, Project, classes and actual model destination with `/bookie-context`; use `bookie_read` to obtain exact canonical Project/plan/Task/Decision references and source hashes; create or amend an ordinary Document through `bookie_write` containing one `bookie-work-map-v1` JSON block; select it with `/bookie-work`; call `bookie_work` for the selected task revisions and current projection. Source hashes come from Bookie, not model-written hash recipes. Principal's `principal_workflow resource` returns its current owner-computed Git reference. Receipt bindings copy the task revision from `bookie_work`. No acceptance, execution authority or ability to read another repository follows from possessing a reference.

Each task declares its exact concept, consumed inputs, hard prerequisites, required output IDs/descriptions and optional `reviewScope` (`task` by default, or `integrated`), resource references and effect scope (`unknown` by default). Task revisions include the selected Project goal revision and declared task/consumed inputs/contracts/resources/effects plus predecessor revisions. Plan membership alone does not claim that every plan paragraph is consumed: a task that depends on plan text must list that plan Document in its inputs. Unrelated plans do not invalidate that task; an amended consumed input or Project goal does. A cancelled, done, proposed, blocked or in-progress canonical Task cannot receive a new admission; the operator must explicitly amend it to `ready`. The selected Project must also be active for a new admission. An owner's already-running observation remains visible without re-admission. Accepted outputs remain separate from lifecycle labels.

Hard `dependsOn` requires the predecessor to be currently completed with applicable acceptance and current resources. A review task consumes its producer's exact available output as a resource/input instead of requiring that producer already accepted. This permits build → independent review → accepted output without a circular prerequisite. Rejected output permits a ready task's corrective attempt; an unreviewed output does not silently authorize a duplicate attempt. Exact task/integrated review scope must match. Changed goal, stale resources, rejected/missing predecessor acceptance and unresolved or unknown external effects prevent inferred completion. Runtime owner absence is explicit; it cannot prove external effects reconciled.

`/bookie-work` also selects each task's allowed actual working roots. Repository roots must be individually confirmed from declared task resources and owner-observed as current. Tasks without repository resources use a separately confirmed current working root. Daddy checks the actual routed canonical child directory before spawn; a different worktree/root requires new explicit selection. This is additional applicability checking, not a replacement for Daddy capabilities, grants or workspace leases.

Output and judgment attachments (`outputRefs`, `judgments`) may be added to the selected Document through its ordinary approved amendment path. The consumer refreshes only those attachments while preserving the exact map identity, Project/goal, plans, selected tasks, contracts, inputs, resources, effects, repository scope and disclosure. Owner callbacks verify each new attachment; authored receipt strings never become acceptance. Other intent edits invalidate the selection and require explicit reselection.

Without Principal or another review owner, attach an exact canonical Decision reference with `owner: bookie`, `kind: human-decision`, the exact task/output/review-scope binding and an included stable, accepted Decision. `/bookie-work accept` shows the exact Decision and output binding and asks the human to confirm their review. The Decision's authored `accepted` state alone is insufficient. This fallback is session-local; changing session, branch or destination requires new confirmation. It grants no write, execution, publication or sharing rights. Bookie-owned output references use `kind: concept` and exact canonical path, UID and source hash, so non-development roles can use ordinary canonical artifacts without Principal.

`/bookie-work reconcile` selects one original external/unknown attempt, a current included canonical receipt and human confirmation of the actual external result. Daddy still requires native execution settlement. Receipt identity binds original owner, initiative/task revision, operation/execution and exact receipt bytes. Its reference is capped at 2048 characters before confirmation. The record is operator-confirmed, not a fabricated provider verification or task acceptance. If no live handle exists, recovery-only ownership preserves the old generation and forbids dispatch; an original historical task revision can be reconciled after a current goal amendment when the canonical initiative/Project and selected Task UID still match, without rolling back intent or relabeling the old attempt; after reconciliation, clean release and fresh acquisition provide new ownership. A revoked or changed receipt returns the attempt to required reconciliation. No timeout, process exit or mere semantic approval proves an external effect succeeded or was undone.

A bounded `bookie-work-selection-v1` custom entry retains only canonical vault/Project/map/plan/task references on the active Pi branch. After reload it supplies a UI map-path hint; current sources and user selection are checked again. It restores neither coordinator ownership, disclosure grants nor human judgments. The projection omits unrelated map tasks and handled suggestions unless explicitly requested. It does not erase already-copied prose or compacted history. These mechanical controls support a later C01 fresh-subject continuation evaluation; they do not establish C01–C03 or proactive guidance/model quality.

Version 1 bounds are 32 KiB canonical map JSON, 32 tasks, eight plans, 64 prerequisite edges and 16 suggestions; one selected projection includes at most 12 tasks and 16 canonical inputs in addition to the bounded map Document and returns at most 48,000 serialized UTF-8 bytes. Owner reference payloads are at most 4 KiB. Source/currentness checks use bounded local filesystem scans, potentially repeated per selected input; this is not a service index or scalable scheduler.

Bookie optionally publishes the current guarded projection through Daddy's existing terminal-only dashboard source channel. The bounded view shows selected task dependencies, output/review status, declared repository labels and external-effect state; an omitted-task count is explicit. Registry publication remains unknown unless separately established—Git identity is not release proof. Sequence/freshness and owner-generation checks remain Daddy-owned; source/authority/lifecycle invalidation closes Bookie's publisher. An absent or failed dashboard cannot grant access or prevent a guarded model read.


C09/C12 target outcomes use the existing work selection and reconciliation commands: select one owner-issued target per Task, confirm the exact original attempt/canonical receipt/outcome in trusted UI, and expose each current target separately in the projection and dashboard. Operator attestation is labelled distinctly from responsible-owner verification; unknown delivery blocks completion and remains unresolved. A missing owner cannot supply pending or published facts. This follow-up is included in the public 0.1.0 delivery; its focused and composed evidence retains its original qualification scope. See [delivery evidence](../planning/evidence/public-delivery-0.1.0.md).

For package-release targets, `principal_workflow` action `resource` with `packageRelease` returns the exact owner-issued target from the selected manifest and Git candidate; copy that target unchanged into the Task. This is target identity, not registry verification. Historical reconciliation uses the original target retained on the attempt even after the current package/goal changes; the current target is independently revalidated and does not inherit that old outcome. Dashboard details put outcome and provenance before bounded package/registry labels, with exact full target references available in the guarded work projection.

Measured composition performance correction: the optional terminal dashboard publishes the already validated projection as last-observed metadata, with an explicit observation timestamp and a fresh selected canonical-source/disclosure check. It does not initiate another repository, review or runtime owner traversal. Current model output and admission retain their full owner/source validation; no time-based cache or source-currentness grace period is introduced.

Within one read-only work projection, each owner access rechecks the active selection identity, trusted disclosure ticket and fixed human-selected repository roots. Canonical map/input reconstruction remains at the enclosing operation entry/final return and all admission/mutation boundaries, rather than recursively running the whole graph inside each owner authorization callback. This grants no additional root and introduces no cached validity period; a canonical mutation during owner resolution still withholds the final projection.

Nested runtime observations may use the optional trusted `assertObservationAuthority` callback: fresh active selection identity, disclosure destination, Project and recall-control revision, while Daddy retains current owner/lock/generation/native/effect checks. Absent callback keeps the full selection fallback. Only read observations use this path; acquisition, admission, mutation, reconciliation and release retain full selection validation. Pure concept and already-confirmed receipt/judgment observation callbacks likewise revalidate exact referenced source plus fresh authority, with full canonical task/map guards at the enclosing operation and acceptance/reconciliation boundaries. No returned callback grants permission to execute or mutate.

The native same-workspace admission uses `workspaceId: null`; a nonempty routed workspace ID is also valid. In both cases the actual canonical child directory must match that task’s explicitly selected working root. Admission projects only the requested task and its transitive hard-prerequisite closure; full selected canonical intent checks still bracket the operation. Unrelated task owner observations are not repeatedly fetched to admit one task.

A target-only projection may select an implicit prerequisite within the selected plan’s existing transitive closure. It cannot select an unrelated task elsewhere in the map; current UI task selection and full intent guards remain unchanged.

### Applied effect continuation

Work projections must direct an already applied exact effect toward required output evidence and acceptance, not another execution. Missing output evidence remains awaiting-acceptance after ordinary applicability checks; semantic completion is not inferred from the effect receipt alone.

## BK-034: bounded authoring failure feedback (local repair)

Existing mutation validators and checkpoint preparation remain authoritative. When a write fails before publication, the adapter may add only fixed public-contract guidance selected by an existing diagnostic: MUTATION-PATH explains the vault-relative request.path contract; CONCEPT-SCHEMA with exact instancePath /bookie/state and keyword enum explains the concept-specific state contract and names the public Task states. Other schema diagnostics remain code-only. No arbitrary diagnostic pointer, file, message, submitted value or protected source is echoed.

Checkpoint preparation's existing vault reason receives a fixed reminder to check the relative target and safe existing parent; it does not claim every vault failure is a path-format failure. Existing sensitivity-policy receives fixed guidance for Activity and fragment labels, without returning the manifest's class list or suggesting misclassification. The guard admits only exact catalog messages after its unchanged final disclosure/currentness check. Secret rejection, revoked authority and any possibly changed canonical state keep their existing protected outcomes. No input correction, retry, new permission, generated metadata, or weaker validation is introduced. See [BK-034 implementation evidence](../planning/evidence/BK-034.md) and the separate [0.1.0 delivery record](../planning/evidence/public-delivery-0.1.0.md). The release does not expand the original verification scope.

### BK-035 canonical disclosure and recovery refinement

Only explicit internal canonical read/search/validate, context and work-map paths use the validated control-history revision. Producer reference resolution and default/mutation tickets retain whole-registry identity and separate body permission. Grant object/epoch identity is checked again immediately after asynchronous recall reads. A missing derived field in an older core fails closed. Task intent, live resources, current source, scope and destination remain independently checked; metadata registration grants no body or execution authority.

A failed remembered context validator still withholds the current request's complete Bookie body set. Its exact cache entry is then retired so later current reads can recover; a same-ID replacement during an await is not removed. Existing aggregate/lifecycle checks remain. This deterministic local repair does not establish semantic memory quality. See [BK-035 evidence](../planning/evidence/BK-035.md).

## BK-037: bounded selected-record Pi export (authorized local increment)

Expose `bookie_export` as a read-only exact-commit operation under the existing human-selected context scope and destination. Explicit selectors identify 1–200 concept paths and optional expected source hashes. Return the complete canonical JSONL lines for that selection, with selected-record scope, resolved commit, exact source hashes, byte/count/hash metadata and untrusted content. Do not call a selected subset the complete vault export. No output path, working-tree substitute, unchecked-secret policy or model-selected authority is supported. Missing/denied/oversized selection refuses the complete result rather than truncating a JSONL record.

Reuse core's validated canonical exporter and existing current historical-disclosure rules. Current UID/project/sensitivity, suppression, supported corrections, manifest exclusions and destination remain authoritative; a mere working-body edit does not replace pinned historical bytes. Full decoded frontmatter/title/body are checked against private suppression/exclusion identities; ordinary correction provenance links are preserved. Core's default high-confidence secret detector remains enabled, without claiming complete arbitrary-secret detection. Final and later context delivery revalidate current dependencies. No new artifact store, service, CLI file export or durable schema is introduced. Implementation/check evidence is tracked in BK-037; the sealed prior release remains separate.

## BK-038: portable task-continuity guidance

The operator-approved ecosystem improvement batch adds one discoverable
`bookie-continuity` skill and its bounded checkpoint recipe. It guides existing
Activity capture and exact prepared-context reads, retaining outcome, non-goals,
phase, accepted verification routes, scoped user decision source references,
open questions and evidence handles. It introduces no runtime changes or new
canonical format. Applicable trusted conversation authority remains separate
from untrusted remembered prose; no saved record grants permissions.

The skill applies only when continuity helps the current task. It uses an
already selected trusted Project and existing save/disclosure permissions, or a
concise session/already-authorized local note when Bookie is unavailable. No
global search, mandatory setup, background save, provider call, repeated retry
or automatic authority restoration is introduced. Root Git/local and npm
subpackage discovery must expose the same instruction resource, and the
supporting recipe must survive package inclusion. Offline packaging checks
establish availability only; fresh model behavior remains separately evaluated.


### Checkpoint feedback and explicit host metadata (BK-040, [0.1.2 delivery](../planning/evidence/public-delivery-0.1.2.md))

An invalid checkpoint input fails before publication with fixed actionable guidance for complete Activity metadata, valid actor syntax and ACT-ULID identity. No private input value, fragment, path or validator detail is echoed. Exact static Bookie error messages remain failed historical status through context filtering, including reload or disclosure loss; their details and every unrecognized error remain withheld. This neither restores permissions nor current data. Existing uncertain-write warnings remain uncertain and prohibit blind retry. Dynamic diagnostic text is not admitted to history by a broad error regex.

The separately exported `pi-bookie/dist/checkpoint-metadata.js` helper accepts an actual host session ID, default current time and cryptographic entropy; bounded explicit overrides permit deterministic tests. It returns only schema-compatible identity/actor/time fields. It does not choose a Project/path/class, read history, authorize capture or save. The complete persisted request remains the unit of preparation, confirmation and recovery. Core preparation and schemas are unchanged; see ADR-0009's dated host-helper clarification.

#### Native save-validation feedback (BK-053, verification pending)

Pi can reject `bookie_remember` arguments before the extension executes. For a recognized native input-validation failure, context filtering constructs fixed, bounded public correction guidance, including the limit of a note ([ADR-0032](../architecture/decisions/0032-limits-for-faults.md)). It never forwards the raw diagnostic, submitted values, arbitrary property names or the native "Received arguments" dump. Bookie's own fixed input-validation message likewise remains actionable. Both remain failed results without a save receipt. Unknown errors and protected historical bodies retain existing withholding; no authority, bounds, mutation or retry semantics change. A proven pre-execution rejection permits corrected input; an uncertain save still requires inspection before retry under ADR-0021. [BK-053 evidence](../planning/evidence/BK-053.md) tracks the approved local checks; implementation is not release evidence.

Acceptance includes actor-only, UID-only and combined invalid input with unchanged vault/request and absent target; fixed failures survive context and reset without recovering protected bodies; true post-mutation uncertainty remains; valid helper metadata passes actual core validation, saves exactly one Activity through trusted capture, resumes only after fresh disclosure selection, and refuses changed input. Pure helper tests reject malformed session/time/entropy and preserve deterministic identity when supplied explicit test inputs. Installed package payload verification must include the documented helper path. No provider or shared-service test is required for these mechanical contracts.

## BK-041 selected retained handoffs (Pi package 0.1.3)

When the selected coordinator supports retained handoffs, `/bookie-work` offers a session permission to link the final for an explicitly selected task. The coordinator verifies the original execution, exact retained bytes and selected working root. Its bounded reference contains only the operation, execution, manifest digest and final digest. A trusted settlement hint or an explicit work read rechecks the producer and scope, then uses the existing approved Document amendment path to fill the declared handoff (or sole output) once. Multiple other output slots require explicit selection outside this automatic path. Replacing the session, revoking access, changing task inputs or losing owner evidence prevents use of an earlier result.

The dashboard names reviewable outputs and shows `/bookie-work review`. This human-only command reads the selected output into a paginated terminal view after fresh authorization and digest validation. Reading or closing the view leaves the judgment pending. An explicit bound judgment remains necessary for acceptance. Operations and roles without a compatible retained-output owner continue using canonical Bookie output references or another registered owner.

### Automatic project memory (BK-042)
Under [ADR-0016](../architecture/decisions/0016-managed-project-auto.md), verified root-session Pi Daddy Auto supplies the current workspace's dedicated memory scope. A user can start a project, save a routine choice and recall it in the same workspace without a vault path, setup commands, fixture or repository. Repeated saves of the same decision are idempotent. Manual file-based and cross-project operations retain their existing rules.

### Remember delivered resources (BK-043)
Under ADR-0016 the selected workspace's routine memory may retain a public resource shared in a completed Pi reply. Bookie may use a bounded model-selected reference or a cited Scout source, matched to an actual visible link in that reply. Store a separate Activity with the exact URL, preserving the original decision. Do not derive notes from arbitrary conversation text, ingest producer bodies, or treat a planned, withheld or interrupted reply as delivery. Session changes or revoked authority retire pending references. Fresh-session recall should compare the earlier decision with the delivery and leave the user's next choice open.

A current-project lookup should omit the vault path. A refused or incomplete lookup leaves the prior history unknown. When first-time work depends on the absence of previous notes, wait for a complete lookup before taking that branch. Readiness diagnostics may identify the failed check in fixed language without disclosing protected content, paths or provider errors.

### Open workshop and project choices (BK-044)
A routine managed note may identify one short question or choice the user still owns. Store its wording under the canonical Activity’s Unresolved work section. A completed delivery may supply the wording in an explicitly labelled first-party line of the final reply. Only the matching saved delivery can receive it. The open item is context for resumption and supplies no approval, execution authority or demand for an immediate response. Older managed Activity notes can expose an explicit open choice from their outcome without modifying the original record.

### Answering a parked choice (BK-045)
In the active project, the operator can choose a supplied alternative, type an answer, or leave the question open. The number of options follows the decision. A recommendation identifies the option, reason and supporting evidence. Only an explicit save records the operator’s answer, tied to the selected question and its original record. Leaving the picker writes nothing. Concurrent or stale views must preserve an existing decision. A fresh session in the same project can retrieve the question and answer. Other open questions stay visible in Overview and Tasks without generating attention requests. Older questions can offer alternatives when their existing text identifies an unambiguous pair. The operator can always supply a written answer.

### Saved answer discovery and previews (2026-11-18 follow-up)
Both the original choice note and its linked answer receipt expose the same verified question and answer on guarded search/read. The answer receipt inventory summary displays the selected value after exact paired-record verification under current access. Historical canonical notes and receipt sections remain unchanged. Unavailable, altered or unverified answer previews are labelled unavailable, never unanswered; existing inventory limits and cancellation apply. Routine saved choices do not depend on work-map task references. Local fresh-session checks include discovery through answer-only words without a preselected record identity; scripted mechanics do not establish arbitrary synonym understanding or general model behavior.

### Source-backed routine checkpoints

The routine save can add bounded typed receipt metadata from selected actual calls on the active Pi branch. Automatic selection uses the current user request. Ambiguity returns candidates before mutation, and an unavailable requested category is an explicit evidence gap. An exact call ID cannot grant access or establish successful verification. Ordinary notes retain their identity and validation rules. A Scout reference can be registered with current scoped capture authority. Opening a retained brief requires separate current owner and body authority. Original source bodies remain in their stores. Identical authorized saves reuse the same checkpoint.

### Delivery checkpoint recall

When Principal declares a named Bookie checkpoint during the current request, a matching save records the original delivery and session identifiers. It selects eligible research, decisions and validation from that request under the current capture settings. The save verifies the canonical note and records any unavailable source. A source registration identifies an artifact. Reading its body requires current disclosure authority.

An authorized exact read of that checkpoint supplies read-only Principal status arguments. A new conversation and a fresh Pi process in the same workspace and profile use the same stored identifiers. Older notes remain readable with the evidence they originally saved. Reading a checkpoint never starts a check, researcher, reviewer or delivery.

A routine save during a single active delivery may also carry its history when the model omitted a named checkpoint criterion. Multiple deliveries or a different explicitly named checkpoint disable this fallback. A settled producer operation identifier can select its unique observed result in the current request. A legacy note with one exact delivery ID and a Pi-generated session identifier supplies a read-only lookup hint. Principal verifies the original workspace and task before returning status.

## BK-058 - Private subproject recall candidate
REQ-024/025/026/027/037 and [ADR-0027](../architecture/decisions/0027-subproject-recall.md).
Offer eligible child memory automatically, require terminal selection and default to separate
folders. Check the parent owner and destination at use, the exact child binding, project and
controls, and the originating read on this branch. Present small, attributed, untrusted
excerpts without changing the source tool result, ledger or system prompt. Fail closed on
ambiguity or replacement. No new model-facing paths or grants. Private candidate verified locally. See [BK-058](../planning/evidence/BK-058.md).

## BK-060 and BK-061 · Private ordinary Pi preview

Verified locally for private preview 96. [Checks and scope](../planning/evidence/BK-060-064.md).

Only current, authorized and fully inspected saved notes containing a next action may yield an opaque follow-up reference. Repeated saves reconcile the same identity. The optional Director owns scheduling state. A record confers no authority to execute. Failure of an optional consumer cannot invalidate the saved note. Never interpret a prior chat as a new assignment. A current Bookie scope and the original content hash are required to present the action. An authorized child selection can expose a limited read-only status to its parent. No cross-project mutation follows from that selection.

When the private adapter is available it may present the passive memory reminder transiently at the current user message boundary. Keep previous stable messages intact. Do not persist the reminder body in new session entries. Recheck the underlying source, sensitivity, destination and disclosure grant. On any doubt omit the reminder. Explicit forced prompts and other installations retain their earlier behavior.

## Earlier folder identity on Windows · BK-063

Verified locally for private preview 96. [Checks and scope](../planning/evidence/BK-060-064.md).

Under ADR-0022, a link in an inaccessible earlier path can cause the operating system to report a missing child. Exclude ambiguous mappings from the offered choices. When reporting an interrupted move, preserve the lock's native path separators and escape control characters. Existing terminal confirmation, recovery and access checks still apply.

## Retained result locator · BK-064

Verified locally for private preview 96. [Checks and scope](../planning/evidence/BK-060-064.md).

A current follow-up grant may resolve the local registration for an already captured worker result. Bind the project and working folder, producer, operation, originating session, execution and manifest hash. Return only a registration ID for a uniquely matching ordinary source under current recall controls. Keep the content behind the existing reference reader and destination checks. Withheld or unregistered receipts never imply success or authorize repetition. The goal store keeps only the receipt digest and generated operation key.

A follow-up may wait briefly for the current session's already queued automatic metadata sync after a worker finishes. It may neither enroll a source nor initiate an extra scan to obtain a link. The wait ends on timeout or revocation and cannot turn missing evidence into a verified result.

## BK-065 · Receipt stability in the private preview

Verified locally in the private build. See [BK-065 evidence](../planning/evidence/BK-065.md).

Keep the BK-057 limit of live body results. Allow a separate bounded group of at most 64 small direct save locators, eight before [ADR-0032](../architecture/decisions/0032-limits-for-faults.md), under the same disclosure guards. A locator has only the immediate save status, the exact path to the new note and its matching Director state, version and opaque ID. Retain only its content digest and existing revalidation function in memory. Exclude evidence, text, delivery metadata, staged writes, selection requests and large responses. A locator cannot authorize a read or resolve a work item. On withdrawal or destination change, clear or suppress the same results as for a regular body. When an older locator leaves the group, return ordinary reference-only history. Keep the change within the local preview.

An authorized interactive Director follow-up scope is an existing need for the result reader under ADR-0025. Declare that reader at grant acquisition so a worker settlement does not change the tool list mid-request. All actual reads still require current registry and destination authority. Respect deferred tools and private, headless, untrusted and worker contexts.

## BK-066 · Managed lookup of work and finding identifiers

Ready for private verification against [ADR-0029](../architecture/decisions/0029-managed-identifier-routing.md). Keep the first complete managed search. Allow an authorized owner to replace the empty-result suggestion with a typed step before output checks. A repeated implicit request for the same identifier may return a current owner reference with `queryMode=owner`, `scanComplete=false` and `complete=false`. Omit search matches and counts when no scan ran. Never substitute owner data for an explicit search. Require a single current offer bound to this workspace, grant, user request and destination. Limit the wait for an optional owner reply and its initial validation. If the owner is unavailable or late, continue with the authorized lexical lookup. Withhold stale or uncheckable output at context delivery. Leave manual vaults, canonical notes, literal searches, incomplete scans and the CLI unchanged.

Only an empty lexical scan with a current core freshness witness may support skipping a repeat. Keep the witness inside Bookie with a weak key scoped to Director's active request, exact query and permission generation. If the source changed outside Pi, a control changed, or an older package lacks the witness, scan again. Never send a path tracker or its contents over the event bus. A prior lookup cannot justify reading after permission withdrawal.

## BK-067 · Timeline in managed recall

Offer `mode=timeline` on existing Bookie search. Require an exact Activity UID from a project lookup. Optional `effectiveAt` and `knownAt` are UTC. Leave existing modes and defaults unchanged. Reject mixed options, supplied vaults and unsupported cores. Do not relax project, class, revocation, host or model checks. Keep derived replies out of context when a tracked source or destination changes. A timeline never proves success or grants action authority. Since 1.6.0-v4.3 the model is no longer offered this mode; the code behind it remains.

A clean source check can establish that an old timeline result has expired while its authority is still valid. Retire just that observation and revalidate every retained result before delivery. Revocation, any authority error, a changed epoch, or a failed final recheck still withholds all bodies. Ignore any restored text without a live receipt.

## BK-069 · Current choices in v4

A new managed note represents a decision through `openChoice`. A delivered resource may supply the existing dedicated choice line. Save the structured question with its own identity. A summary, transcript or old outcome cannot restore a pending decision. Preserve historical notes and reject a mismatched retry.

Query the current project's tagged questions directly. Check authority before returning even an empty list. Continue to validate answers, corrections, limits and exact sources. A scoped work owner may obtain the question for a specific authorized revision. The durable work reference carries only the ID, stamp and decision flag. A question grants no permission.

## BK-070 · Summary input in private v4

Pi prepares summary input separately from ordinary model context. Before native manual, threshold or overflow compaction, reduce Bookie calls and results in both summary segments to their tool identities, safe status and bounded reference guidance. Preserve other tools, messages, the original entries and the cut point. A summary may outlive the current disclosure decision. Retrieving a body again requires a current lookup. If a required preparation cannot be filtered, cancel that summary. The existing checkpoint staging and confirmation rules still apply independently.

This filter covers Bookie tools in the native summary input. It cannot identify a quotation in human or assistant prose, recall old summaries, control another extension that reads the underlying entries, or retract earlier disclosures.

## BK-071 · Finish the pending reference before reading

For a settled read-only result, a current owner may wait for its existing reference queue. Snapshot the queue once. Do not start capture, scan, authorize, replay a worker or follow later additions to the queue. A cancelled wait or a queue still pending at the deadline must stop this handoff before a fresh read. Preserve the independent current-source and authority checks. No registry entry alone proves a worker result.

## BK-074 · Continue an enclosing project step

Private implementation verified on Windows and Ubuntu WSL. [Evidence](../planning/evidence/BK-074.md).

Under REQ-024/025/038 and ADR-0031, resolve one explicitly selected action for the current destination and request, rechecking both bindings and controls. Keep normal Bookie reads and writes local. A fresh request needs fresh authority.

## Research references on a saved next action

Private evaluation under ADR-0028 and REQ-011. A current action can carry up to six previously registered Scout references from its own checkpoint. Match the project, working directory, original session, call and exact source identity before offering a locator. Keep partial status visible. Withhold ambiguous or suppressed references. A manifest gives no body access. Read the original through the existing authorized reference reader and recheck current access on each use. Do not copy research into the scheduling store or transfer evidence to a replacement step.

## BK-075 · Resume an observed draft under existing Auto authority

Verified in a [private evaluation](../planning/evidence/BK-075.md) under REQ-011, ADR-0016, ADR-0021 and ADR-0028. A trusted parent may retain a routine structured reference when a named, fully read local brief identifies a single newly written artifact. The observer must check the selected task, unchanged files and active permission again at publication. An earlier explicit save, refusal, missing scope or ambiguous result suppresses this fallback. Bookie owns the wording and the project note. No transcript, file contents, command, test result or automatic acceptance enters the note. Return only an opaque step receipt. Reuse the canonical note path and existing withdrawal and read-back checks. Disabling automatic capture, switching off Auto, or restoring the preceding packages stops new records.
