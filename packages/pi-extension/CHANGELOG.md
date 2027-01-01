# pi-bookie release notes

## [1.6.0-v4.3]

This version is developed and tested with Pi 1.9.0. Other versions of Pi are not tested.

### Long notes and large projects

- A note can now hold 400,000 bytes, and Pi reads a long one back in parts. Before, Bookie refused a summary above 2,000 characters, or above 4,000 with evidence.
- Search shows the place of the match in a long note and leads from page to page, so that every match can be reached.
- A project memory may hold 50,000 notes and 512 MiB. Before, Bookie refused it above 2,000 notes or 16 MiB.
- When a text is too large, the refusal says how large it is, how large it may be and what to do instead.
- Open questions no longer disappear from the dashboard behind fifty answered ones.
- Beside Director, a request reads all notes again for the reminder only after one of them has changed. A search or a read usually looks at all notes once; before, it did so again for each note it had found. It still takes longer the more notes there are: with a thousand, a search takes about two to five seconds and a save eight to twenty.

### Correcting a note

- A new note can replace older ones. The old notes stay on disk and searchable, are marked with the note that holds now, and are no longer brought up by the reminder, also not in the conversation that corrected them.
- In a vault that you selected with `/bookie-context`, the later note is named only when its class is allowed.
- When a current note already has the same title, the reply to the save says so, so that Pi can correct it.
- A proposed note with a title in Japanese, Chinese, Cyrillic or another script is no longer dropped as a duplicate of a different note.

### Passwords and keys

- Bookie also refuses keys of npm, GitLab, Hugging Face, PyPI and SendGrid, signed web tokens, signed addresses, webhook addresses, and passwords written in a sentence or a command. The refusal does not repeat the value and says what to write instead.
- Ordinary notes about these things are saved, for example `max_tokens: 4096` or "Refresh token: rotated every 30 days".
- One note that seems to hold a key no longer silences the reminder of the others. In the same way, the automatic checkpoint before a compaction leaves out only the messages that seem to hold a key.

### Reminders and history

- In the terminal the reminder keeps its place in the conversation, also after Escape. Before, without Director, it was gone with the second message, and the provider could not reuse what it had already read.
- The reminder reads whole notes and considers up to 200 different words of your message instead of the first eight.
- Up to 64 results of reading and 64 receipts of saving stay in the conversation, instead of eight each. Pi has to read a note again less often.

### Fewer messages

- The automatic review sync says something only when it registered a new result, found an entry it could not read or could not finish. When a file was in use, it first tries once more by itself. When the package Director leads the window, Bookie shows nothing by itself: what you have to know, such as the two warnings that do not pass by themselves, Director tells you, once. Lines about the automatic checkpoint at a compaction are left out.
- When the list of 1,024 links to results of other packages is full, Bookie makes room by forgetting the oldest links that no note uses. The results themselves stay where they are. Before, new results could not be linked any more.
- A saved note shows one line in the terminal. Open it to see the whole receipt.

### Task history

- One archive holds 256 MiB, 5,000 tasks and 500,000 entries, instead of 32 MiB, 128 tasks and 10,000 entries.
- `/bookie-task track` and `/bookie-task checkpoint` name the files whose content is not kept, and why. The limit of 4 MiB for all tracked files together is gone; 32 files of 1 MiB each remain.
- A file that seems to hold a password or a key no longer stops an export or an import. Its content is left out, and the message says of how many files.

### Changed tools

- `bookie_read` and `bookie_checkpoint` are offered to the model when they are needed, no longer from the first request. `PI_BOOKIE_EAGER_TOOLS=1` still offers all seven from the start.
- `bookie_search` has the modes `search`, `candidates` and `recent`. It no longer takes a vault path, a filter or a date, and the modes `exact` and `timeline` are no longer offered.
- `bookie_remember` has fewer fields. To offer two answers for an open question, word it as "Should … use X, or Y?" or "Which … (X vs. Y)?". A checkpoint of a Principal delivery links its research, decisions and validation by itself, up to 60 results.

### Going back to an earlier version

- Notes stay plain files. An earlier version shows only the beginning of a long note and refuses a project memory above 2,000 notes or 16 MiB. Nothing is lost by that; this version reads it again.

## [1.6.0-v4.2]

- Preserve authorized work references across sessions and recover recent scoped activity under the current Bookie grant. Record a checked draft for review without treating it as approved.

## [1.6.0-v4.1]

- Add time-aware recall, scoped recovery, and current-access checks for Pi history.

## [1.5.0] - 2026-12-23

- An authorized parent session can recall bounded historical clues from a selected child project. It cannot use the clues to grant access or write to the child.
- Let a local Director follow an authorized saved next step by reference. Recheck access on later turns, preserve earlier prompt text when the evidence is unchanged, and handle queued worker results without silently enrolling sources.
- Keep moved-folder confirmation separate from a missing review source.

## [1.4.3] - 2026-12-22

- Automatic project reminders now give `bookie_read` the full vault path, including the leading slash. Long excerpts can be shortened without leaving a partial path. Untitled notes display a single path.

## [1.4.2] - 2026-12-17

- When Bookie reaches its eight-result history limit, it retires up to four older results together. This changes earlier prompt text less often. You may need to read an older note again. Permission checks and the eight-result cap still apply.

## [1.4.1] - 2026-12-11

- `bookie_remember`'s parameters no longer open with an `anyOf`. On a local OpenAI-compatible server (Qwen) every call to it in the pi-daddy benchmark runs arrived with no arguments at all: 551 calls, once 355 in one answer. The likely cause, not yet confirmed on that server, is that a server which turns a tool's schema into a grammar keeps only that top-level rule, under which no title can be written. The rule said that a summary without selected evidence is at most 2000 characters; Bookie's own check still refuses a longer one before saving, with the same message, and the field's description still says so. A test now keeps every Bookie tool's parameters free of top-level `anyOf`, `oneOf`, `allOf` and `not`.

## [1.4.0] - 2026-12-01

- Shorter workspace-memory guidance. While workspace memory is ready, Bookie's per-request guidance keeps only rules that apply on any turn: retrieved notes are historical, when to save and recall, delivery saves, read-back honesty, recap lookup and privacy. Field limits, `nextAction`/`openChoice` use and retry rules stay in the tool declarations, and the `bookie-continuity` skill keeps the situational detail. The guidance falls from 571 to 224 o200k proxy tokens (ADR-0026).
- On Pi hosts with structured prompt sections the guidance is its own `bookie_memory` section instead of a replacement system prompt, so Pi's prompt stays structured and a tool declared later in the session is appended instead of rewriting the request's leading message. A host without sections, or a prompt another extension already forced, still gets the text appended.
- `bookie_search` results that include saved choices (`choiceResolution` or `choiceDisposition`) carry a fixed `choiceInterpretation` field that explains how to read them; this guidance no longer travels with every request.

## [1.3.0] - 2026-11-30

- Every request declares only the four everyday tools: `bookie_search`, `bookie_read`, `bookie_remember` and `bookie_checkpoint`. `bookie_reference_read`, `bookie_task_history` and `bookie_propose_memory` stay callable by other tools, including Daddy's parent-run proxy for specialists. They are declared on the next request after a prompt or result names them, a lookup succeeds, one of them runs as a nested call, or a resumed branch already used them. Set `PI_BOOKIE_EAGER_TOOLS=1` to declare all seven from the start; `PI_BOOKIE_DEFER_TOOLS=1` still declares none (ADR-0025).
- Shorter `bookie_remember` and `bookie_propose_memory` descriptions. Field limits stay in the schema, and a rejected save still names every limit. Bookie's share of a first request falls from 2,051 to 1,203 o200k proxy tokens.

## [1.2.1] - 2026-11-28

- Keep the latest request, recent public conversation, and tool success and failure counts when distilling a checkpoint before compaction. Interactive sessions report why an automatic checkpoint was skipped.
- Retry a disclosure check when another process changes the vault directory during its read. Each attempt checks the original ticket again. Persistent instability and disclosure denials still block launch.

## [1.2.0] - 2026-11-28

- Turn-1 Bookie tools, specialist memory proposals with reconciliation, and Windows-safe bounded FS + FIFO test hang fix.

## [1.1.0] - 2026-11-27

- Automatically register retained review results when workspace memory is available, including after resume. Settings can disable background sync, and manual sync remains available.

## [1.0.4] - 2026-11-25

- Strictly validate nested `ecosystem.json` fields (`models`, `modelFallbacks`, `bookie`) and fail closed on invalid configs.
- Honor `modelFallbacks.fast`, comma-separated `PI_ECO_MODEL_FAST`, and skip catalogued models whose provider lacks configured auth.

## [1.0.3] - 2026-11-25

- Removed orphaned `retained-handoff.ts` and stale `bookie_work` reference in `bookie-continuity/SKILL.md`.

## [1.0.2] - 2026-11-25

- Retain user decisions from string and text-block messages.
- Reject cancelled or failed distillations and honor the configured fast model.
- Save distinct checkpoints with canonical activity IDs and exclusive file creation.

## [1.0.1] — 2026-11-25

- Updated `README.md` and `packages/pi-extension/README.md` to reflect `1.0.1` SQLite FTS5 passive recall, `/bookie-distill`, `ecosystem.json`, and remove stale JEV / `bookie_work` references.

## [1.0.0] — 2026-11-24

- v1.0.0 major release: removed retired `bookie_work` consumer, added `~/.pi/agent/ecosystem.json` config support, passive `<project_memory>` auto-recall, and canonical OKF `auto-distill`.

## [0.13.1] — 2026-11-24

- Emit canonical OKF Activity frontmatter in `auto-distill` and add contextual deferred Bookie tool activation in `before_agent_start`.

## [0.13.0] — 2026-11-24

- Add automatic cheap-model checkpoint distillation on `session_before_compact` + `/bookie-distill` command (`PI_ECO_MODEL_FAST`, fail-closed secret scanning, `sensitivity: internal`).

## [0.12.0] — 2026-11-24

- Add passive session-start `<project_memory>` auto-recall via `systemPromptOptions.sections` backed by `pi-bookie-core@0.5.0` SQLite FTS5 (fail-closed sensitivity and secret checks).
- Defer all 12 Bookie tools (`exposure: "deferred"`) to eliminate Turn-1 tool-schema bloat while remaining discoverable via Pi's built-in `tool_search` and `codemode`.

## [0.11.1] — 2026-11-21

- A checkpoint can identify a single active delivery and retain its observed sources even when the delivery omitted a named checkpoint. Older notes that name one delivery can supply a read-only lookup.

## [0.11.0] — 2026-11-21

- Named Principal checkpoints now record the delivery and observed source references. An exact read returns the arguments for looking up that delivery after a new session or a fresh launch.
- The save verifies the stored checkpoint and records source availability under current access.

## [0.10.0] — 2026-11-21

- Save one project checkpoint with its outcome, open choice and selected evidence. Evidence-backed summaries support up to 4,000 characters. Ordinary saves keep their 2,000-character limit.
- Follow retained Architect decisions, Principal verification receipts and paged Scout briefs after starting a new Pi session. Recall checks current access and identifies missing sources or ambiguous matches.
- Uses the existing pi-bookie-core 0.4.0. Earlier project notes remain readable.

## [0.9.0] — 2026-11-20

- Read and resume a selected local task, retain observations, track selected working files in separate Git history, and move historical evidence between workspaces. Requires pi-bookie-core 0.4.0.

- Correct a mistaken Open choices item through a compatible dashboard's **Not a separate decision** action. The original note stays intact, no answer is invented, and other choices remain open after a new session.
- Keep corrections separate from saved answers in recall. Updated writers arbitrate answers and corrections under the existing vault lock; a conflicting answer from an older writer remains readable with an explicit conflict. The extension pins its compatible core version.
- Save each genuine decision once. Progress summaries can refer to existing choices without creating another combined question.

## [0.8.2] - 2026-11-19

- Keep rejected save inputs actionable in Pi history, including the 2,000-character summary limit, while hiding private argument dumps. Preserve existing save permissions, bounds, exact receipts and uncertain-write recovery.

## [0.8.1] - 2026-11-18

- Show the verified selected answer in saved-answer Memory previews and return the same question/answer when recall finds either the original question or its answer receipt. Historical notes remain unchanged.
- Reuse unchanged derived answer previews only after a fresh complete scan confirms both record identities and revisions under current access; cold previews still require exact paired inspection.
- Keep inaccessible or altered answer previews explicitly unavailable; preserve paired-record permissions, cancellation and existing bounds. Add fresh-session recall through answer-only terms alongside the existing dashboard choice checks. Core remains exactly 0.3.0; no JEV or model call is added.

## [0.8.0] - 2026-11-18

- Reconnect saved project memory after a folder moves with the terminal-only `/bookie-reattach` command. It shows matching evidence, old/new paths and saved contents, and reconnects only after confirmation. Existing notes, decisions and disclosure permissions are preserved.
- Recover interrupted reattachment safely, protect nonempty destination memories, and retain previously recorded Git evidence when a later Git probe cannot answer. Memories without recorded matching evidence are not silently adopted.
- Verify dashboard memory inventory and refresh even with no open choices, including fresh-session recall and selected, custom and deferred answers. The relocation fixture now runs without administrator privileges.
- Keep the extension compatible with the exact released `pi-bookie-core` 0.3.0 dependency; no core update or JEV call is required.

## [0.7.0] - 2026-11-17

- Save a known next work step with `nextAction`, separately from the user's unresolved choices. Already-authorized review or build work can remain in the handoff without creating a dashboard question.
- Clarify input limits and direct correction of rejected save arguments, while retaining read-before-retry for uncertain writes. Preserve next actions through resource delivery and fresh-session recall; existing notes and the exact core 0.3.0 dependency remain compatible.

## [0.6.0] - 2026-11-16

- Show saved project-note titles, brief summaries and honest counts in a compatible Pi Daddy dashboard, including after a new chat. Keep unavailable access distinct from an empty notebook.
- Refresh the visible dashboard even when no choices are open. This local display uses current project permissions without requesting provider credentials; model-facing recall and choice controls retain their existing disclosure checks.
- Preserve saved choices, older dashboard hosts and exact core 0.3.0 compatibility. No model call, JEV use or automatic saved decision is added.

- Reconcile historical blockers with the current authorized task without bypassing real prerequisites, permissions or explicit stop conditions.
- Return exact read parameters after an immediate saved or already-saved project note, so requested read-back selects the right note even when titles repeat. A successful save does not itself claim read-back or semantic verification; pending final-reply deliveries remain pending.

## [0.5.0] - 2026-11-16

- Offer possible project-memory matches when approximate wording misses the strict search, with shared words and exact source references instead of confidence percentages.
- Explain the next step after a complete search finds no strict match. Let users select a possible match, clarify, or continue without prior context; a suggestion never becomes a saved decision automatically.
- Preserve strict, recent and exact search, project boundaries and disclosure permissions. Includes the exact automatic dependency pi-bookie-core 0.3.0; no model or JEV call is added.

## [0.4.0] - 2026-11-13

- Find managed project notes using all query words regardless of case or order, and explicitly browse the most recent recorded notes.
- Show result limits and incomplete/clipped recall clearly. Exact search, project boundaries and disclosure permissions remain available and unchanged.
- Add a scripted Pi 1.5.2 fresh-session/choice CI check. Includes the exact automatic dependency pi-bookie-core 0.2.0.

## [0.3.1] - 2026-11-10

- Include these release notes in the npm package so Pi 1.5 and newer can explain subsequent updates on a fresh launch.
- Project memory, choice controls, permissions and stored records are unchanged.

## [0.3.0] - 2026-11-10

- Answer a saved project choice from the Pi Daddy dashboard by selecting an option or writing your own answer. Choose Later to leave it open.
- Recall the answer after starting a fresh Pi session in the same project; other unanswered choices stay open.

## [0.2.3] - 2026-11-10

- Keep an explicitly outstanding choice under Unresolved work so it remains visible after a fresh session without demanding immediate attention.

## [0.2.2] - 2026-11-10

- Use the current trusted workspace for automatic project recall. Keep a refused lookup distinct from a successful search with no matches.

## [0.2.1] - 2026-11-09

- Remember the public resource actually delivered in a completed reply, including its exact link, for later project recall.

## [0.2.0] - 2026-11-09

- With Pi Daddy Auto enabled in a trusted parent workspace, create private project memory on first use and save and recall routine notes in that folder.
- Standalone Bookie retains explicit project and disclosure selection.
