# Bookie

Bookie is a local-first, Git-native project ledger for people and agents. It keeps tasks, documents, research, decisions, activity checkpoints, files, and evidence in an [Open Knowledge Format (OKF) v0.2](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)-compatible bundle and exposes disciplined workflows through a Pi extension.

For Bookie alone, see [Package installation](#package-installation). To try a task with shared memory, review and a dashboard, follow the [Pi ecosystem quickstart](https://github.com/mojomanyana/pi-daddy#start-here).

The local ledger foundation, BK-030–037, is released in `pi-bookie` and `pi-bookie-core` 0.1.0 under MIT. [PR #42](https://github.com/mojomanyana/bookie-pi-skills/pull/42), matching CI, immutable tag and exact npm archives are recorded in [delivery evidence](docs/planning/evidence/public-delivery-0.1.0.md). The released Pi maintenance version 0.1.1 adds optional task-continuity guidance (BK-038), delivered through [PR #43](https://github.com/mojomanyana/bookie-pi-skills/pull/43), matching CI and verified npm bytes; see [0.1.1 delivery](docs/planning/evidence/public-delivery-0.1.1.md). That maintenance release retained core 0.1.0.

[BK-032](docs/planning/evidence/BK-032.md) adds the local model-facing consumers: prepare/read/revalidate exact context handles, resolve registered producer references without a shell, and restore only opaque references after session changes. Trusted project/destination permission remains mandatory; producer text requires a separate explicit body choice. Missing components return unavailable rather than launching replacement work. These consumers are included in the 0.1.0 release; package delivery does not establish general live-provider or memory-quality guarantees.

### Project memory with Pi Daddy Auto

When Daddy Auto gives Bookie access to a trusted workspace, Bookie checks the current session for saved delegation results on startup, resume, and when Auto turns on. It registers missing references locally and reuses existing records. The dashboard setting **Bookie automatic review capture** controls this check and capture of new result references. It defaults to on. Turn it off to sync explicitly with `/bookie-capture sync` while capture is authorized. The automatic check says a line only when it registered something new or found an entry it could not read, and warns when it could not finish; nothing is lost then, because Daddy keeps the results and the next check finds them. When the package Director leads the window, it speaks for all packages and these lines do not appear. Two warnings it shows for Bookie, once each: that new notes cannot link to new results, because the notes of the project use all 1024 links, and that the check could not finish because the list of these links is damaged.

Start Pi in the folder for your project and describe a choice to remember. In a trusted parent session with Auto enabled, Bookie creates its private workspace memory on first use, saves short project notes, and can retrieve them in a later session opened in that folder. The extension keeps these records in Pi's user directory. Standalone Bookie retains manual vault and destination selection. See [automatic project memory](docs/architecture/decisions/0016-managed-project-auto.md).

### Related project history (private preview)

In a trusted Pi Daddy Auto terminal with Director, reading a file inside another managed project can offer a choice. Keep folders separate, or allow Bookie to show up to three eligible public or internal history excerpts from the named subproject for the current session and model. Later searches can pick up saves from a live session in that folder. Bookie labels each excerpt as historical evidence. Saves still go to the parent project. Use `/bookie-context off` to withdraw automatic context. Excerpts can reach the selected provider, and the model may quote them in a reply.

### Moving or renaming a project folder (unreleased)

Automatic memory belongs to the exact folder, so after a move or rename Bookie starts a new, empty memory there. In the moved folder, type `/bookie-reattach` in the Pi terminal. Bookie lists only earlier projects whose folder is no longer at its recorded path and whose recorded Git commit is in this folder's history, or that are the same renamed folder, with old and new paths and note counts. It re-attaches only after you confirm. A clone or fork with the same history also matches, and a disconnected drive looks like a deleted folder, so check the paths. A folder that still exists is treated as a copy and is not offered, and a memory without Git or same-folder evidence is never offered. It never runs automatically and Pi's model cannot use it; with Pi Daddy Auto on, the model can recall the attached notes right away, as in any project. Memory saved before this version recorded folder locations cannot be matched yet. See [ADR-0022](docs/architecture/decisions/0022-reattach-moved-project-memory.md).

## Current status

The private BK-066 evaluation adds a shortcut for a repeated work or finding ID. After a complete empty managed lookup, an authorized Director can point to the owning step. The first search still runs. An unchanged repeat in the same request can return an explicit owner reference. Choose `mode=search` for a fresh word search. Without Director, ordinary searches continue. See [SPEC-003](docs/specs/003-pi-extension.md#bk-066--managed-lookup-of-work-and-finding-identifiers) and [ADR-0029](docs/architecture/decisions/0029-managed-identifier-routing.md).

| Area             | Available now                                                                                                                                                                          | Remaining work                                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Canonical core   | Lossless Markdown/YAML, validation, conflict-safe mutation, Evidence capture, local search/inspect and exact-commit JSONL export.                                                      | Verified through BK-011.                                                                                                               |
| CLI and Pi       | Read/query CLI; Pi read, search, validate, approved writes, curated checkpoints and bounded selected canonical JSONL export.                                                           | CLI filesystem-writing commands are deferred by ADR-0008.                                                                              |
| Shared retrieval | Merged authenticated HTTP contract, projection, ingestion, source preflight, Fenced candidate storage, owned rebuild admission/lifecycle and qualified immutable local runtime images. | BK-017 S8 stored-stream completion, lexical search/context, evaluation/activation, production startup/Compose and scale qualification. |

The canonical profile is verified. Shared retrieval is still incomplete: S5 private trusted recipe/builder verification and S6 fenced input claims/output attachment are delivered. S7's private owned controller and optional existing-v1 rebuild/status/cancel routes are delivered in [PR #36](https://github.com/mojomanyana/bookie-pi-skills/pull/36), with final integrated approval and matching merged-main CI. Completion/serving and production deployment/scale qualification remain pending. [PR #28](https://github.com/mojomanyana/bookie-pi-skills/pull/28) merged at `2026-10-10T00:12:09Z` as `4774ce18f47a5e979ab1d09365a2b2377af26458`; matching PR and merged-main CI succeeded. BK-025 is Done; BK-017 remains Ready/partial and SPEC-004 In progress. Delivery reconciliation merged in [PR #29](https://github.com/mojomanyana/bookie-pi-skills/pull/29); its merged-main CI passed. This service status does not negate the separate public local-ledger packages; no production shared-retrieval qualification is claimed. See the [backlog](docs/planning/backlog.md) for acceptance and the [handoff](docs/planning/next-session.md) for development status. Shared-code and build improvements are recorded in [BK-025](docs/planning/evidence/BK-025.md).

The bounded BK-017 integrity/policy repair and **BK-026–029 local safety increment** merged in [PR #30](https://github.com/mojomanyana/bookie-pi-skills/pull/30) as `eb2a34f31977165b866927ce0ac0d04bc5f34376`; matching PR and [merged-main CI](https://github.com/mojomanyana/bookie-pi-skills/actions/runs/40872106782) passed, including all **938 tests**. BK-026–029 are Done: host-loader queue sharing, hash-free excluded write results, nonblocking request reads and supervised CLI parsing. See their [delivery evidence](docs/planning/evidence/BK-026.md#post-merge-delivery-reconciliation--2026-10-29-utc), the dated [principal assessment](docs/planning/principal-assessment.md) and the [handoff](docs/planning/next-session.md). BK-017 remains partial; no further retrieval feature was enabled. Docker access is restored. Fresh S5 runtime/deployment qualification passed **1/0/0** and **10/0/0**; four clean builds reproduce the local artifact recorded in [BK-017 evidence](docs/planning/evidence/BK-017.md#s5-changed-candidate-qualification--2026-10-29-utc). S5 supplies only authenticated private recipe provenance and independently verified complete output, not a controller or serving capability. S5 merged in [PR #32](https://github.com/mojomanyana/bookie-pi-skills/pull/32), with delivery recorded in [PR #33](https://github.com/mojomanyana/bookie-pi-skills/pull/33). The corrected S6 increment passes real Redis **25/0/0**, fresh runtime **1/0/0** and deployment **10/0/0**; see [S6 evidence](docs/planning/evidence/BK-017.md#s6-fenced-output-attachment--2026-10-30-utc). S6 is delivered in PR #34/#35. Corrected S7 passes real Redis **29/0/0**, root checks **1000/0/0**, runtime **1/0/0** and deployment **10/0/0**; see [S7 evidence](docs/planning/evidence/BK-017.md#s7-owned-controller--2026-10-30-utc). Attachment remains `building` with its reservation held, not complete or servable. S7 is delivered with final integrated APPROVE and [matching merged-main CI](https://github.com/mojomanyana/bookie-pi-skills/actions/runs/41130311607); see [delivery evidence](docs/planning/evidence/BK-017.md#s7-delivery-completed--2026-10-30-utc). The first S8 increment now implements a private, unconnected actual stored-output verifier, with fresh local root **1031/0/0**, Redis **49/0/0**, runtime **1/0/0** and deployment **10/0/0**; see [S8 delivery evidence](docs/planning/evidence/BK-017.md#s8-integrity-delivery-completed--2026-11-03-utc). This private increment is delivered in [PR #38](https://github.com/mojomanyana/bookie-pi-skills/pull/38), with final integrated approval and exact merged-main CI **1031/0/0**. The S8 controller-owned bounded writer/verifier is delivered in [PR #40](https://github.com/mojomanyana/bookie-pi-skills/pull/40). Latest root **1160/0/0** passes and matching Redis **71/0/0** evidence is retained. After separate operator authorization, the repaired current harness passes fresh runtime **1/0/0** and deployment **10/0/0**, with four independently clean `6d033e…` artifact images, complete bounded traces and confirmed owned cleanup; see [current qualification](docs/planning/evidence/BK-017.md#s8-current-harness-qualification--2026-11-04-utc). No retries or budget changes occurred. The earlier timeout remains unexplained, not retroactively passed. The complete 27-path increment has independent integrated APPROVE, matching corrected-head CI and [exact merged-main CI](https://github.com/mojomanyana/bookie-pi-skills/actions/runs/41821298026) **1160/0/0**; see [delivery evidence](docs/planning/evidence/BK-017.md#s8-writer-delivery-completed--2026-11-04-utc). See [writer evidence](docs/planning/evidence/BK-017.md#s8-owned-payload-writer--2026-11-03-utc). This is increment delivery, not full BK-017 completion or production acceptance. Integrity success still holds `building` with its reservation/renewable lease; Search/evaluation/completion/serving and production/scale gates remain.

## Dashboard contents and exact save locators (released in 0.6.0)

BK-049/050 add scoped dashboard note titles, summaries and honest counts, refresh without open choices, and exact read-back parameters after immediate saves. Historical blockers are reconciled with the current authorized request while preserving actual prerequisites and stop conditions. Dashboard metadata uses a separate local permission check without resolving provider credentials; model-facing recall and choice controls retain disclosure checks. The richer view needs the optional compatible Daddy capability; older hosts retain legacy updates. Core stays exactly 0.3.0. [BK-049 evidence](docs/planning/evidence/BK-049.md) and [BK-050 evidence](docs/planning/evidence/BK-050.md) record 1306 passing combined checks and scripted native Pi 1.5.2 session/read-back mechanics. [Public delivery](docs/planning/evidence/public-delivery-0.6.0.md) records the merged PR, green CI and exact verified public archive.

## Managed project recall (released in 0.4.0)

The 0.4.0 Pi package and its exact `pi-bookie-core@0.2.0` dependency add normalized all-word recall and explicit recent-note listing for managed project memory. Exact search and manually selected vault behavior stay available. Results disclose caps and incomplete scans. See [BK-047 validation](docs/planning/evidence/BK-047.md) and [the recall contract](docs/architecture/decisions/0017-managed-lexical-recall.md); [public delivery](docs/planning/evidence/public-delivery-0.4.0.md) records the merged PR, hosted CI, exact npm archives and installed Pi 1.5.2 check.

## Confirmable lexical recall (released in 0.5.0)

BK-048 adds explicit managed lexical candidates after approximate requests miss the strict all-word search. Suggestions retain exact source references, require user confirmation and exact reading, and never become a saved decision automatically. Existing strict/recent/exact modes and permissions remain unchanged. See [ADR-0018](docs/architecture/decisions/0018-confirmable-lexical-candidates.md) and [local verification](docs/planning/evidence/BK-048.md). [Public delivery](docs/planning/evidence/public-delivery-0.5.0.md) records the compatible core 0.3.0 dependency, green CI and verified registry archives.

## Local ecosystem foundation (released in 0.1.0)

BK-030 and [BK-031](docs/planning/evidence/BK-031.md) add trusted session/project capture, cooperating writer locks, exact extractive context bundles, local suppression/correction controls and metadata-only producer receipts. A current or pinned-commit bundle records its sources and is revalidated before reuse. Current exclusions and sensitivity rules still apply to historical inputs. Bookie does not infer engineering approval from memory, a producer result or a successful hash check.

These optional local features do not enable the unfinished retrieval service. Existing profile 1.0 records remain canonical; the explicitly initialized recall sidecar must be preserved during rollback. Saving and model disclosure are separate human-controlled permissions. See [ADR-0013](docs/architecture/decisions/0013-local-recall-and-producer-references.md) for exact representation, resource limits, recovery and trusted-host boundaries.

## Design commitments

- OKF Markdown in Git is canonical.
- Redis and embeddings are rebuildable retrieval indexes.
- Capture is explicit; checkpoints require request-specific user approval or a human-selected session/project routine-capture permission. No model argument grants authority.
- Evidence is hashed; activity records become append-only after merge.
- Storage and embedding providers remain replaceable.
- The corpus stays useful without Pi, Redis, or any external vendor.

## Start here

| Reader                   | First documents                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Any contributor or agent | [Agent guide](AGENTS.md), [documentation map](docs/INDEX.md)                                                                      |
| Product/brainstorming    | [Vision](docs/product/vision.md), [requirements](docs/product/requirements.md), [open questions](docs/planning/open-questions.md) |
| Architecture             | [System overview](docs/architecture/overview.md), [ADRs](docs/architecture/decisions/)                                            |
| Planning                 | [Roadmap](docs/planning/roadmap.md), [backlog](docs/planning/backlog.md), active specification                                    |
| Implementation           | [Specifications](docs/specs/), [definition of done](docs/planning/definition-of-done.md)                                          |

## Package installation

The released public package names are **pi-bookie** and its automatic dependency
**pi-bookie-core**, licensed under MIT ([ADR-0015](docs/architecture/decisions/0015-public-package-names.md)). Install the Pi package with:

```bash
pi install npm:pi-bookie
```

The 0.1.1 Pi maintenance release adds the `bookie-continuity` skill and recipe
while retaining the exact unchanged core 0.1.0 dependency.

Core installs automatically; users do not need a second Pi package. Direct Node
consumers import `pi-bookie-core`. Root, CLI and service remain private. Local/Git
development installation remains supported. When replacing an old private
`@bookie/pi-extension` entry, select only one Bookie extension source; vault data,
tool names and trusted permission setup are unchanged. Historical evidence keeps
the old package names and hashes.

## Repository commands

```bash
nvm use
npm ci
npm run check
```

Use the [Node 24 toolchain](docs/planning/toolchain.md). `npm run check` runs formatting, lint, typechecking and all repository/workspace tests, including packaging. `npm test` runs just the test workflow. Local SQLite FTS5 indexing runs automatically via Node 24's built-in `node:sqlite`.

## Repository shape

```text
packages/core/         lossless parsing, validation, safe mutation, local query, and SQLite FTS5 index
packages/cli/          read/query automation and CI interface
packages/pi-extension/ Pi tools, approved writes, and checkpoint hooks
docs/                  product, architecture, planning, and executable specs
examples/vault/        minimal OKF + Bookie fixture
test/                  repository-level contract tests
```

## Scope

Bookie is operational recordkeeping, not financial accounting, real-time collaborative editing, or compliance-grade WORM storage. See [vision and non-goals](docs/product/vision.md#non-goals).

Bookie code and documentation are licensed under [MIT](LICENSE); see [ADR-0014](docs/architecture/decisions/0014-mit-project-license.md). Third-party dependencies retain their own licenses. The local-ledger packages are published; this license does not complete the separate service release.

### SQLite FTS5 Passive Recall & Auto-Distill (v1.0)

`pi-bookie-core` embeds a fail-closed local `node:sqlite` FTS5 index (`sqlite-index.ts`) supporting both YAML and JSON frontmatter across project OKF markdown vaults — with zero external database or service processes.

- **Passive `<project_memory>` Auto-Recall (`auto-recall.ts`):** automatically surfaces top relevant project notes at Turn 1 without burning extra tool calls.
- **Canonical OKF Auto-Distill (`auto-distill.ts` & `/bookie-distill`):** distills durable decisions and lessons on session compaction or on demand via `/bookie-distill`, routed through your fast model tier.
- **Contextual Tool Declarations:** `bookie_search` and `bookie_remember` are declared from Turn 1; `bookie_read` follows with the first reminder or successful lookup. `bookie_checkpoint`, `bookie_reference_read`, `bookie_task_history` and `bookie_propose_memory` stay callable and are declared once a prompt or result names them or one runs as a nested call ([ADR-0025](docs/architecture/decisions/0025-contextual-tool-declarations.md)). `PI_BOOKIE_EAGER_TOOLS=1` declares all seven from the start.
- **Single Config (`~/.pi/agent/ecosystem.json`):** configure `models.fast` and `bookie.{autoRecall,autoDistill}` once alongside `pi-daddy`, `principal-pi-skills`, `pi-scout-research`, and `skill-harness` (env vars override when set).

### Local checkpoint reliability

Bookie validates checkpoint errors before writes, preserves safe failure history, and exposes explicit host-side metadata helpers. See [the checkpoint recipe](packages/pi-extension/skills/bookie-continuity/references/checkpoint-recipe.md).
