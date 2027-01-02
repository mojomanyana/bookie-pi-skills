# `pi-bookie`

To install Bookie alongside the dashboard and other Pi tools, follow the [Pi ecosystem quickstart](https://github.com/mojomanyana/pi-daddy#start-here).

**Start with an empty folder.** Open the folder as a trusted Pi project. With Pi Daddy Auto on, Bookie provides private memory for that folder without a setup command, Git repository, or project files. Tell Pi a decision in your own words. For example: “I'll choose the theme for our community workshop. Ask me for it, then remember my answer.” In a new Pi session in the same folder ask “What workshop theme did I choose?” A different folder has its own memory.

Pi can call `bookie_remember` to retain a short project note and `bookie_search` or `bookie_read` without a vault path to recall it. Auto covers routine project notes at meaningful boundaries. It does not import old vaults, record whole conversations, or publish notes. Bookie checks the current model destination before returning note contents. Turning off Pi Daddy Auto ends this automatic access; it does not erase saved notes. With Pi Daddy absent or Auto off, explicit Bookie project selection remains available as before.

In `1.0`, `pi-bookie` also provides passive `<project_memory>` Turn-1 auto-recall (powered by `pi-bookie-core`'s local `node:sqlite` FTS5 index), canonical OKF `/bookie-distill` + pre-compaction auto-distillation, contextual deferred tool activation, and shared configuration via `~/.pi/agent/ecosystem.json` (`models.fast`, `bookie.autoRecall`, `bookie.autoDistill`).

For distillation, `PI_ECO_MODEL_FAST` overrides `models.fast`. An unavailable configured model skips the checkpoint. With neither setting, Bookie uses the current session model.

Distributable Pi package for Bookie tools. Canonical behavior belongs in `pi-bookie-core`; follow [SPEC-003](https://github.com/mojomanyana/bookie-pi-skills/blob/main/docs/specs/003-pi-extension.md) and the Pi-specific constraints in [AGENTS.md](https://github.com/mojomanyana/bookie-pi-skills/blob/main/AGENTS.md#pi-implementation-constraints).

Saved dashboard answers are separate project notes. Memory previews show **Answered: your choice** after checking the original question and its answer. Ask Pi using a few words from the topic or answer; it can read the matching record and report the verified question/answer even if the older question note still says it was open. An unavailable preview is not an unanswered question. Routine choices do not depend on a selected work map or task list.

### Working on a task

Use `/bookie-task` in a trusted interactive Pi session to see the current task, start another task or select an earlier one. Daddy Auto supplies its existing managed-memory grant. With Bookie alone, `/bookie-task enable` lets you grant routine capture and model disclosure for this session. `/bookie-task off` pauses the task-history integration for the session. A new session can retrieve the existing task after access is established.

`bookie_task_history` reads the current task, observed steps and exact references to task-linked notes. Other project notes remain searchable with the ordinary Bookie tools. Check important claims against the component that did the work. `auto-files` allows automatic before/after capture of ordinary code and documentation that Pi writes or edits in this task, including a newly created file. Use `track` for explicit paths to capture around shell, bulk or delegated actions and `checkpoint` for a manual snapshot. File history reports known capture gaps. The separate `protection` setting can require a before-image when a direct edit targets an explicitly tracked file. Other optional capture failures let work continue. Shell and remote changes outside tracking can leave gaps. The local Git history is outside your source repository. The capture supports up to 32 selected paths of UTF-8 text with at most 1 MiB each. Protected or unsupported material is marked in the manifest.

`/bookie-task export` creates a local task archive with its descendants, known prerequisites, retained file bytes and permitted linked memory revisions. Exact verified answer and classification receipts travel with their question. Select `export-project` explicitly to include the entire local task graph and currently readable records in the managed project. The terminal names the private export directory before writing. These are unencrypted files. The result reports any limited memory coverage. If an earlier version kept a file that now seems to hold a password or a key, its content is left out, and the message after an export or an import says of how many files. Files whose content was not kept at a checkpoint are not counted there. An external dependency’s contents, owner-private runtime reports and files outside the capture selection require their original sources. Use `import` to retain an archive in another workspace. Select `archive` and its receipt ID to inspect historical records under current disclosure settings. Incoming history cannot select tasks, dispatch work or modify existing notes or workspace files. One archive holds up to 256 MiB, 5,000 tasks and 500,000 entries.

### Moving or renaming a project folder

Memory belongs to the exact folder. After you move or rename a project, the next Pi session there starts an empty memory; your earlier notes are still on disk. Open Pi in the moved folder and, while Pi is not responding, type `/bookie-reattach`:

- Bookie lists earlier project memories whose recorded folder is no longer at its path, with the old and new paths, the evidence, the number of saved notes and open choices, and when they were last used. "Not found" includes a folder on a disconnected drive or unmounted volume; if that is the case, this folder is a copy. A folder deleted and re-cloned or restored at the same path also counts as gone, so its memory can come back, as does an earlier path that now leads to this folder under another name (a case-only rename, or a link left by a move).
- Bookie offers a memory only with evidence: Git (the commit Bookie last recorded there is in this folder's current history) or the same folder (same device, inode and creation time after a rename). A clone or fork with the same history also matches Git evidence, so check the paths. A memory with neither is never offered.
- An earlier folder that still exists is a copy or fork and is never offered. Recorded Git history that does not match this folder excludes a memory. Bookie lists what it did not offer and why; projects unrelated to this folder that still exist are not listed.
- Nothing changes until you confirm the dialog that names both folders. Afterwards the old folder no longer finds the memory, and running the command again finds nothing to move. If Pi stopped in the middle of an earlier re-attach, the next run cleans up first; if it reports a leftover lock file, remove that file as the message says and run the command again.

The command works only in the interactive terminal of a trusted folder; print, JSON and RPC modes refuse. It refuses when this folder already has saved notes or edits, so memories are never merged or overwritten. The empty memory Auto created after the move is set aside, not deleted. Re-attaching grants nothing new and the model can neither run nor see this command, but with Pi Daddy Auto on, the model in this folder can recall the attached notes right away, as in any project with Bookie memory. Bookie records each folder's location and Git commit when it opens the memory, so memory last used by an older version cannot be matched until that folder is opened once at its original location.

### Finding a saved note

Managed project memory searches all words in the query across the title and body, ignoring case, punctuation and word order. For example, `workshop resource` can find **Workshop learning resource**. Unicode is normalized with NFKC and lowercase; tokens are whole sequences of letters/numbers. This does not infer synonyms or word stems. Use `mode: "recent"` with no query when you want to browse recent notes instead. The default is ten results; `limit` asks for more, and one page holds at most 50. Notes sort newest recorded `bookie.occurred_at` first, falling back to `generated.at`, with canonical path as a stable tie-break; missing dates sort last. The timestamp describes the note, not independent verification of its claims.

Check `complete`, `scanComplete`, `resultsTruncated` and `outputTruncated`. More matches than one page shows make `complete: false`; `nextOffset` leads to the next page. An excerpt is a short part of the note: its beginning, or in a long note the place of the match with its `excerptOffset`. Read a selected note when its full contents matter. Results/counts include only the authorized project and classes, after suppression. No result can be inferred from a refused or incomplete lookup.

Manually selected vaults retain literal, case-sensitive substring search and canonical-path order. The mode `exact`, which requested that behavior explicitly, is no longer offered to the model. `recent` mode is not available for manually selected vaults. Returned `matching` and `ordering` identify the behavior used. The existing core `searchVault` and CLI search contracts are unchanged.

BK-013 through BK-015 expose five local tools:

- `bookie_read` reads one explicitly selected local concept by canonical path or UID.
- `bookie_search` searches the words of the saved notes. It takes a `query`, a `mode` (`search`, `candidates` or `recent`), a `limit` and an `offset` for the next page. It has no filter for date, type, project, status, state, sensitivity or tag any more: use words of the note, or `recent` for the latest ones.
- `bookie_validate` validates an explicit vault, optionally against a local Git base ref.
- `bookie_write` creates or amends one concept from a bounded JSON request file through policy-bearing core APIs and Pi's complete file-mutation queue.
- `bookie_checkpoint` prepares a sensitivity-filtered Activity from structured fragments and either writes after trusted UI approval or applicable session-scoped capture permission or stages the prepared snapshot for approval before compaction.

Excluded write successes serialize an explicit `redacted: true` variant without source/previous hashes, identities or source sizes; included and policy-neutral contracts retain their required hashes. Consumers must narrow that variant before reading hashes. Rollback disables affected writes, never restores fingerprint leakage ([BK-027](https://github.com/mojomanyana/bookie-pi-skills/blob/main/docs/planning/evidence/BK-027.md)).

A checkpoint of a Principal delivery links the research, decision and validation results of the current request by itself: up to 60, of plain test runs only the latest six. The note contains bounded references, observed tool status, any missing category and the number of results it leaves out. A successful shell call alone establishes no product outcome. A note can be long: the maximum is 400,000 bytes, and `bookie_read` gives it back in parts through `offset`. Each search and each save looks at all notes of the project, so with a thousand notes a search takes about two to five seconds and a save eight to twenty. A note that corrects earlier ones names their paths in `replaces`: they stay on disk and searchable, marked `replacedBy`, and are no longer reminded. When notes with the same title are still current, the reply to a save names them once with their first words. A registered Scout brief stays with Scout and can be paged under the current project and body disclosure grant.

All but the search accept an explicit vault path. Read can also use the currently selected project; search always does. Operational failures are reported as errors; tool output remains bounded to Pi's 50KB/2,000-line limits. Retrieved text is labelled untrusted. Excluded reads fail with static redaction. Write and checkpoint arguments cannot assert approval. Ordinary writes require trusted Pi UI confirmation of the canonical vault, target and exact request snapshot. Non-interactive calls fail closed unless a structured checkpoint matches the human-selected session permission below. Checkpoint preparation accepts complete caller-supplied metadata, never raw transcripts, and generates no canonical identity or timestamp. Declined, cancelled, failed, and no-UI pre-compaction capture never blocks compaction. The package starts no background resource and performs no network, commit, or push operation.

Run `/bookie-capture` in Pi to select an existing canonical vault and Project and approve routine Activity capture for this session. Matching checkpoints may retain vault-declared, non-excluded `public` or `internal` summaries and evidence references without another dialog. Other writes still ask. Run `/bookie-capture off` to revoke; reload, session replacement, fork and shutdown also revoke, and children inherit nothing. Labels are assertions, not semantic detection of personal data; this local storage permission grants no disclosure, sharing or training authority.

Cooperating Bookie writers hold `.bookie-write.lock` over revision checks and publication. Contention waits at most five seconds and supports cancellation. A terminated owner can leave a lock; it is never stolen automatically. Before manual recovery, stop all writers and establish that the recorded owner is no longer running, then remove only the selected vault's retained lock. General filesystem editors remain outside this cooperation guarantee.

Request files open nonblocking/no-follow, then must be stable, singly linked regular files. The 8,000,000-byte endpoint is accepted; one extra byte, malformed UTF-8/JSON, FIFO/substitution, directory, symlink or hardlink fails statically. Request abort reasons are not echoed. Failed immediate/staged checkpoint reads release the session slot before returning ([BK-028](https://github.com/mojomanyana/bookie-pi-skills/blob/main/docs/planning/evidence/BK-028.md)).

The public MIT-licensed package `pi-bookie` installs its matching `pi-bookie-core` dependency automatically. Install it with `pi install npm:pi-bookie`. It is made for Pi 1.9.0; other versions of Pi are not tested.

From a built repository checkout, load the package temporarily with:

```bash
pi -e ./packages/pi-extension
```

Or install the local package path:

```bash
pi install ./packages/pi-extension
```

Both the root Git manifest and local subpackage load `src/index.ts` through Pi's TypeScript loader, which maps Pi imports to the actual host (including its mutation queue). The archive ships only the standalone checkpoint metadata helper and its declaration under `dist/`. Loading a compiled entry from a development build can bypass host mapping. Pi packages are `*` host peers, as Pi asks of its packages, never production dependencies. This version is developed and tested with Pi 1.9.0.

Git `prepare` builds core JavaScript, declarations and schema assets only; Pi loads the extension TypeScript itself. This works with production installs that suppress host peer installation (`npm install --omit=dev --legacy-peer-deps`). Development builds still compile/typecheck the complete extension and retain `dist` declarations. Clean relocated root/local installation and independent real-host-loader create/amend/checkpoint interlocks are default tests. See [BK-026 evidence](https://github.com/mojomanyana/bookie-pi-skills/blob/main/docs/planning/evidence/BK-026.md).

BK-030 has local required-check evidence on the Pi 0.85.1 development baseline and seven additional model-free real-loader cases on an existing Pi 1.4.0 host. These qualify package loading and shared create/amend/checkpoint queues, not a full interactive/provider run. See [BK-030 evidence](https://github.com/mojomanyana/bookie-pi-skills/blob/main/docs/planning/evidence/BK-030.md). The implementation subsequently shipped in public 0.1.0 through PR #42; those historical checks retain their original scope.

### Session disclosure and optional producer references

Before model-facing Bookie tools can return data, run `/bookie-context` in the trusted Pi UI. Select a vault, an included Project revision and the allowed declared sensitivity classes, then confirm the currently selected provider/model. The extension binds the effective transport endpoint locally as a digest; it never stores keys, headers, or an authenticated endpoint URL. The confirmation also permits initialization of the local recall-control sidecar if it has never existed. A deleted/corrupt control file is not silently recreated. `/bookie-context off`, a model selection change, or session lifecycle replacement revokes this disclosure. Saving permission is separate.

The guard covers every registered Bookie tool, including progress callbacks, errors and result details. It rechecks scope, controls, and destination after asynchronous work. Reads disclose only selected-project concepts in permitted classes. Searches omit global counts and diagnostics. Validation returns a static completion notice; detailed local diagnostics and a validity judgment are not disclosed by that notice. Write/checkpoint results contain static outcome only; checkpoint previews remain in the local confirmation UI. If disclosure changes after a mutation, the tool says local state may have changed and withholds protected output; inspect locally before retrying. Already sent conversation history and arbitrary other Pi extensions are outside this output boundary.

`/bookie-capture` can select structured summaries, producer reference metadata, or both. Reference capture asks for a vault-declared, non-excluded metadata sensitivity class. It stores technical producer references, including original owner identifiers and local paths that may contain user/project names: no final text, raw transcripts, guessed payload classification, or approval claim. Capture permission alone never authorizes sending those records to a model. `/bookie-capture off` revokes capture while leaving independent disclosure permission intact.

With Pi Daddy present, a trusted optional event delivers new durable-result references. `/bookie-capture sync` reconciles missed notifications without launching work. Each command examines at most 256 current-owner entries; partial scans retain an in-memory continuation. Repeated registrations reuse the same exact record; changed identity/digest or suppressed records refuse. A failed page resets traversal rather than skipping unregistered references. Missing Daddy reports unavailable, while existing Bookie state remains usable. Missing Bookie never changes Daddy completion. Producer absence, corrupt/missing artifacts and unfinished admissions are not successful completion evidence. The automatic check says a line only when it registered something new or found an entry it could not read, and warns when it could not finish; nothing is lost then, because Daddy keeps the results and the next check finds them. When the package Director leads the window, it speaks for all packages and these lines do not appear. Two warnings it shows for Bookie, once each: that new notes cannot link to new results, because the notes of the project use all 1024 links, and that the check could not finish because the list of these links is damaged.

The trusted bridge now supports bounded exact historical reads through `bookie_reference_read`. No Bookie or Daddy package dependency is required by the other. Metadata capture alone never permits body disclosure; see the separate body selection below.

Concurrent cooperating writes can conservatively invalidate a disclosure snapshot even when the selected Project did not change. A successful local mutation may therefore have its confirmation withheld; this is not a no-effect proof and never triggers an automatic mutation retry.

### Bounded context consumers (released BK-032)

After `/bookie-context` selects a project and actual model destination, `bookie_context_prepare` accepts up to 200 exact paths in that project and returns an opaque `bundleId` plus source references. `bookie_context_read` reads or revalidates that handle; optional `inputIds` select required inputs. It refuses changed sources, current suppression, changed controls, or changed destination. Working-tree and explicitly pinned committed source modes preserve their distinct representations. These are untrusted excerpts, not permission, approval or a guarantee that a derived conclusion is correct.

A bundle holds up to 1 MiB of text. A read returns what Pi shows of one tool result (50 KB); a longer text has `complete:false` and a `nextOffset`, and the same call with that `offset` gives the next part. A required-input consumer must read all parts. Each session keeps at most 16 live bundles. Local validation remains a bounded filesystem scan, not an indexed retrieval service.

In the private v4 build, the built-in Pi summary receives a short status for each Bookie tool result. Bookie removes the tool arguments and result bodies from that summary request. Use a current lookup to recover evidence. Saved entries stay intact. This does not remove quotes from messages, change previous summaries or filter other extensions that read the original session.

Reload/fork/model changes revoke live state. Pi retains only a compact manifest (no source body); context restoration exposes opaque handles, never old bodies or permissions. After a fresh human disclosure choice, `bookie_context_prepare({fromBundleId: ...})` can rebuild an active-branch handle from pinned selectors. Changed source hashes still refuse. Bookie filters its own tool results and strips their details during context assembly; it cannot purge quotations in assistant prose, summaries, compaction text or another extension's messages. Revalidation is optimistic against cooperating storage, not an atomic freeze of external filesystem edits.

`bookie_reference_read` accepts a saved registration ID. Use `part: manifest` for metadata. For a retained Scout brief use `part: brief`, then pass each returned `nextOffset` as `offset` until it is null. Cite the saved findings and keep any recorded gaps visible. For delegated results use `part: final` or `part: partial`. Producer bodies are default-denied even when their reference metadata can be disclosed. In trusted Pi UI, `/bookie-context producer` selects one registered producer instance/owner and declares the body class within already permitted classes for the selected project/destination. This is session-only standing permission; it is not automatic personal-data detection. `/bookie-context off` or any session/model replacement revokes it. Historical output stays labeled historical, exact producer hashes are checked, and nothing is imported as canonical memory. A missing part, missing source, changed source, suppression, absent producer and denied authority are distinct typed in-process results where the cause is actually known; unknown/corrupt transport remains `unavailable`.

Trusted host integrations may request `bookie:resolve:v1` with exact current owner, a context/producer reference, and a reply callback. Successful replies contain bounded excerpts, exact references, completeness and `assertCurrent()` for the final aggregate check. A trusted per-request body callback can authorize only the exact stored reference, part, project and actual destination; no model argument supplies it. A no-UI child without current trusted disclosure and exact body authority is denied. The optional bridge cannot launch children, run a shell, grant semantic approval or silently retry work.

Legacy `bookie_read`/`bookie_search` results already sent during the same live session remain historical observations. Replay rechecks their project, control revision and destination, but does not rescan each source on every context assembly. Use the prepared-context tools when current source identity is required; session/model replacement still reduces legacy history to a static notice. This avoids adding repeated full-vault scans to ordinary conversation replay.

### Correcting an authoring failure

Mutation request.path is a vault-relative Markdown path such as projects/demo/task.md; Bookie read selectors and frontmatter project/relation references retain their separate /projects/... form. Keep the existing validators and use the returned fixed guidance to correct the request explicitly. For a Task, bookie.state is one of proposed, ready, in_progress, blocked, done or cancelled; lifecycle status is a separate field. Checkpoint Activity and fragment sensitivity labels must be declared by the selected vault, and the Activity class cannot be excluded. Do not relabel content merely to make a write pass.

Selected path, state and checkpoint-sensitivity failures now return bounded static hints. Other schema errors remain code-only; protected values, arbitrary validator messages and private source bodies are withheld. A changed disclosure grant still withholds feedback, and a possibly completed mutation still warns against blind retry. This repair is included in public 0.1.0; source-level tests alone are not installed-package or publication qualification.

## Selected canonical export

After trusted `/bookie-context` selection, `bookie_export` accepts `selectors`
(1–200 exact paths with optional `sourceHash`), a full local `commit` hash, and
optional `maxBytes` (at most and by default 1 MiB). A long export comes in parts:
pass the returned `nextOffset` as `offset`. It returns complete canonical JSONL
records, including frontmatter, plus selected-record source references, count,
byte length and output hash. It writes no files and includes no Evidence binary
resources. An oversized, missing or denied selection fails as a whole.

Current project, sensitivity, exclusions, suppression, correction and destination
rules still govern historical records; a later permitted body edit does not
replace the committed bytes. Private identities in decoded record metadata are
withheld, while ordinary correction provenance remains usable. Core performs its
whole-source validation and existing high-confidence secret detection first;
unselected diagnostics and whole-vault receipts are not disclosed. This does not
claim arbitrary-secret detection. Context replay rechecks current authority and
source eligibility; session changes never restore an export body automatically.
Exported content is untrusted data, not engineering approval or execution authority.

## Compact task continuity

The optional [bookie-continuity skill](skills/bookie-continuity/SKILL.md) can
start by itself when work is continued, handed over or recovered. It helps any
Pi role keep the requested outcome, non-goals, current phase, scoped user
decisions, accepted verification alternatives and exact evidence references
together. It reuses existing Activity checkpoints and prepared-context tools
inside an already selected project. Without Bookie access it uses the current
session or an already-authorized local note; it does not require setup before
ordinary work continues. Stored summaries never supply permissions.

Both the Git/local and npm package manifests advertise the continuity skill.
A trusted Pi caller can use `createCheckpointMetadata` from
`pi-bookie/dist/checkpoint-metadata.js` to construct a checkpoint once from the
current session identity. The [checkpoint recipe](skills/bookie-continuity/references/checkpoint-recipe.md)
shows how to persist that request and resume it with the selected project's
capture and disclosure permissions.

When Pi shares a public learning resource or other public reference, a managed project can remember the delivery as a separate Activity. Pi can stage an exact HTTPS URL using `bookie_remember` with `deliveryUrl`. A completed Scout result can supply cited URLs directly. Bookie matches the URL against the finished reply before saving it. Project recall can then distinguish a planned action from a resource actually shared. This records the shared reference, not an independent verification of the page. Plain publisher URLs are supported; private, credential-bearing and query URLs are outside this capture path.

Routine notes can include a short `nextAction` for known work still to do, such as an already-authorized independent review. It is saved under **Next action** and creates no dashboard question. Use `openChoice` only for a concrete unresolved decision the user still owns; saved text does not grant permission or settle a decision. Both fields are one line.

Bookie does not save a note that seems to hold a password or an access key. The refusal does not repeat the value. It asks the model to save the note without it and to say where it is kept instead. Notes about passwords, tokens and limits are saved, for example `max_tokens: 4096` or "Refresh token: rotated every 30 days". A reminder leaves out only the notes that seem to hold a key, not the others.

In the private v4 build the dashboard uses structured questions. Earlier summaries remain readable. Wording in a summary alone does not schedule a decision. Director checks the saved question again before releasing a pending step for planning.

Save each new decision once, in its own note. When writing progress, refer to existing questions in `summary`; do not combine them into another `openChoice` or copy them into a new choice note.

For a single delivered resource, a visible `Open choice: …` line in the final reply also fills the Activity’s Unresolved work field. With compatible Pi Daddy, select the question under **Open choices** and press **Enter**. Pick an option, type your own answer, or decide later. Saving records your answer for subsequent sessions in this project. Other questions remain open. A question saved as plain text accepts a written answer. For older questions that explicitly give a pair as “which … (A vs. B)” or “Should … use A, or B?”, Bookie also offers the two original labels. These suggestions carry no inferred preference. Bookie does not automatically reinterpret or delete existing questions.

If a progress summary was mistakenly listed as a choice, select **Not a separate decision** in a dashboard that supports the action and confirm it. Only that item leaves Open choices. Its original note stays in memory, no answer is recorded, and the correction survives a new session. **Decide later** leaves a genuine choice open. This explicit correction uses no wording-based guessing and does not alter previous answers.

Recall reports a verified correction separately as `choiceDisposition`, alongside `choiceResolution` only when a real answer exists. Updated answer and correction writers coordinate through the existing vault lock. An older writer cannot honor a correction it does not understand: if it later records an answer, both records remain intact and recall reports the answer with a classification conflict. Older dashboards do not offer the correction action, and older Bookie versions may show corrected items again. No core migration is required.

To present alternatives, word the question as “which … (A vs. B)” or “Should … use A, or B?”, and give the reason for a recommendation in the summary. For example, if the workshop brief says “Practise grid references,” that supports a street atlas with an index grid. A more specific brief changes the recommendation. For an exercise on six-figure National Grid references, an OS map fits the worked example showing how to locate a point within a square. Cite the [Ordnance Survey exercise](https://www.ordnancesurvey.co.uk/mapzone/assets/doc/map-skills/Grid-References-en.pdf) when that evidence is part of the project. If participants are simply choosing a favorite map, leave the options unranked.

### Release notes

[CHANGELOG.md](CHANGELOG.md) ships inside the npm package. Pi 1.5 and newer can
show entries newer than the last seen package version on a fresh launch. The
first observation records the installed version without showing old entries.
Upgrading from a release without a changelog can therefore be silent; later
version changes can display their new entries. This is update information, not
an extra prompt or a model call.

## Flexible recall candidate (BK-048, unreleased)

After a complete managed search finds no strict word match, its `nextStep` points to `mode: "candidates"` or shorter key terms in the same project. Candidate mode returns unconfirmed partial word matches, ordered by distinct matching words, title matches, recorded time and path. It returns ten matches unless `limit` asks for more; `nextOffset` leads to the next page. Returned matched terms explain the lexical overlap; they are not confidence percentages. There is no stemming, synonym model, or new provider call.

Offer the useful candidates, with no fixed number of choices, plus none of these or the user's own clarification. Exact-read the selected source and verify its identity before relying on it. Selection does not automatically save a decision. None of these rejects the presented possibilities, not all history. Failed or incomplete recall remains unknown; the user can clarify or choose to continue without past context unless their instructions require stopping. Current project, class, suppression, destination and source checks still apply. Manual vaults reject candidate mode. The new core export requires a compatible paired release before this capability is delivered.

When Director checks a finished worker, Bookie waits for the reference save already in progress. A cancellation or a wait beyond ten seconds leaves the result for reconciliation. The wait itself starts no scan, worker or additional save.

## Private preview of dated recall

`bookie_search` no longer offers this mode to the model. Its code remains: in a managed project it takes `mode: "timeline"` and an Activity UID from a permitted lookup as `query`. Optional UTC timestamps `effectiveAt` and `knownAt` select when the fact applied and the latest recording date to include. They default to now. Use this mode without a vault or filters. A returned note is untrusted evidence. A stale, disputed or unavailable answer requires a current source check. Choosing an earlier date cannot restore withdrawn access. Ordinary search modes remain available.

Timeline can resolve up to 1,000 linked records in one lookup. It can follow a correction from either end and reuse a shared source within that lookup. It checks access again on the next request. If the history exceeds the limit, check the source directly before relying on it.
