# pi-bookie-core release notes

## [1.6.0-v4.3]

### Long notes and large vaults

- A checkpoint text can have 400,000 bytes instead of 24,000, and any number of fragments. When a text is too large, `prepareCheckpoint` returns its size in `bytes`.
- Recall and prepared contexts read the whole vault, up to 50,000 concepts and 512 MiB, instead of 2,000 concepts and 16 MiB.
- `searchVault`, `recallVault` and `suggestVault` take an `offset` for the next page. In a long note the excerpt shows the place of the match, and `excerptOffset` says where it stands.
- `inspectConcept` takes a `contentOffset` and returns `nextOffset`. The new `inspectConcepts` reads several paths in one scan.
- A prepared context holds 200 notes and 1 MiB of text, instead of 16 notes and 48,000 bytes. A selected export holds the same.
- A statement in the timeline may rest on up to 100 others instead of twelve.

### Corrected notes

- A note can name the notes it replaces in `bookie.replaces`. Search, recall, suggestions and exact reads report `replacedBy` for the older ones. `searchVault` and `recallVault` leave them out with `currentOnly`, and the reminder never shows them.
- Only a note that the caller may see replaces another. For this `searchVault` also takes `include`, like `recallVault`.

### Passwords and keys

- The detector also knows keys of npm, GitLab, Hugging Face, PyPI and SendGrid, signed web tokens, signed addresses, webhook addresses, and passwords in a sentence or a command. Ordinary notes about tokens, passwords and model limits pass, and so does code such as `OpenAI(api_key=key)`.
- A note of an earlier version that seems to hold a key now is withheld: the reminder, prepared contexts and selected exports leave it out or answer `policy`. It no longer blocks the other notes of a commit. `exportCanonicalJsonl` still refuses the whole vault as long as it holds such a note.

### Reminder index

- `queryVaultFts` answers the same whoever searched with this index file before. Callers with different `allowedSensitivities` can share one file, but each change between them reads the notes of the other classes again.
- The index reads whole notes and considers up to 200 different words of a query. It has tables of its own in the same file. Those of earlier versions stay for the way back; only the old text of changed and deleted notes is removed from them.

### Task history and links

- One archive holds 256 MiB, 5,000 tasks and 500,000 entries.
- A file or a note that seems to hold a key no longer stops an archive, neither when it is exported nor when it is imported or read. Only that one is left out: a file stays in the list with its name, size and digest and is marked `withheld` instead of its `data`; for a note `memory.limited` is set. An import returns the number of both in `leftOut`, and `withheldFiles` counts the files of an archive. Archives of earlier versions can be read. An earlier version refuses an archive with a file marked in this way.
- A full list of producer references makes room by forgetting the oldest ones that no note names and no control uses.

Existing vaults and task histories need no migration.

## [1.6.0-v4.2]

- Companion release for pi-bookie 1.6.0-v4.2. Core behavior is unchanged.

## [1.5.0] - 2026-12-23

- Fix Windows Git paths for private file checkpoints. Long paths are enabled only for the isolated Git operation. Existing vaults and index formats stay compatible.

## [1.4.3] - 2026-12-22

- Companion release for pi-bookie 1.4.3. The core code and index format are unchanged.

## [1.4.2] - 2026-12-17

- Companion release for pi-bookie 1.4.2. Core behavior is unchanged.

## [1.4.1] - 2026-12-11

- Companion release for pi-bookie 1.4.1. No core change.

## [1.4.0] - 2026-12-01

- Companion release for pi-bookie 1.4.0: shorter workspace-memory guidance in its own prompt section and choice interpretation on search results. No core change.

## [1.3.0] - 2026-11-30

- Companion release for pi-bookie 1.3.0: contextual tool declarations and shorter save and proposal descriptions. No core change.

## [1.2.1] - 2026-11-28

- Distinguish a vault directory changing during a bounded read from an invalid or unreadable scope. The extension can now retry an interrupted check while preserving the original disclosure limits.

## [1.2.0] - 2026-11-28

- Companion release for pi-bookie 1.2.0: Turn-1 Bookie tools, memory proposals, and bounded FS.

## [1.1.0] - 2026-11-27

- Companion release for pi-bookie 1.1.0 and automatic capture of completed reviews.

## [1.0.4] - 2026-11-25

- Repaired retired SPEC-004 documentation anchors in `packages/core/README.md` and `docs/specs/002-core-and-cli.md`.

## [1.0.3] - 2026-11-25

- Removed unused `work-map` modules, retired retrieval-service protocol schema, and obsolete SPEC-004 prose (~2,500+ LOC).

## [1.0.2] - 2026-11-25

- Coordinate the core release with the checkpoint reliability fixes in pi-bookie.

## [1.0.1] — 2026-11-25

- Updated `README.md` and `packages/core/README.md` to document local `node:sqlite` FTS5, passive recall/distill, and `ecosystem.json`, removing stale references to `bookie_work` and `apps/service`.

## [1.0.0] — 2026-11-24

- v1.0.0 major release: local-first OKF canonical core + zero-dependency Node 24 SQLite FTS5 hybrid index (`queryVaultFts`) with fail-closed sensitivity and secret controls.

## [0.5.2] — 2026-11-24

- Parse both YAML and single-line JSON frontmatter in `queryVaultFts` and wrap FTS5 sync in a SQLite transaction.

## [0.5.1] — 2026-11-24

- Maintenance release aligned with `pi-bookie@0.13.0` OIDC publishing.

## [0.5.0] — 2026-11-24

- Add zero-dependency rebuildable SQLite FTS5 index (`queryVaultFts`) using Node 24's built-in `node:sqlite`, enforcing fail-closed sensitivity filtering and secret detection.
- Remove unfinished `apps/service/` Redis microservice.

## [0.4.0] — 2026-11-20

- Reuse a validated project scope when the complete file and directory identities still match. Changes to the vault trigger a fresh inspection.
- Add durable local task observations, explicit file capture, background Git publication and portable historical bundles. Canonical OKF note formats remain readable.

## [0.3.0] - 2026-11-16

- Add `suggestVault` for bounded, unconfirmed lexical candidates with exact source references and explicit matched-word explanations.
- Apply host visibility before candidate counts and ranking. Preserve `searchVault`, `recallVault`, canonical records and their existing result contracts.
- Candidate ranking is deterministic word overlap, not semantic confidence. No provider, index or JEV dependency is introduced.

## [0.2.0] - 2026-11-13

- Add separate normalized all-word `recallVault` and explicit recent-note listing with recorded-time ordering and visible result limits.
- Preserve exact `searchVault` behavior and the existing canonical format.
