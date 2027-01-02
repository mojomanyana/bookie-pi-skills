---
name: bookie-continuity
description: Keep a compact task checkpoint and retrieve exact decisions or evidence when continuing, handing off, or recovering work.
license: MIT
compatibility: Pi; Bookie is optional. No Principal, Pi Daddy, Scout, JEV, service, or provider dependency.
---

# Task continuity

Keep the user's outcome in view across interruptions, roles and repositories. Use a short checkpoint when it prevents repeated questions or repeated work. Do not add a memory step to a simple task that already has enough context.

## Keep one compact checkpoint

Retain only what the next useful action needs:

- Requested outcome and explicit non-goals.
- Current phase, last settled result and next action.
- Accepted verification routes, their scope and unresolved limitations.
- Scoped user decisions, the original user source reference when available, and any later replacement or revocation.
- Open questions that materially affect the next action.
- Exact artifact, evidence and execution references; fetch bodies only when needed.

Use original references supplied by the source or owning tool. Never invent message IDs, hashes, workspace permissions or approval. If a source lacks a stable reference, identify the observed session/turn or supplied file honestly and mark the locator unavailable.

A saved statement such as “fallback review allowed” is context, not permission. Follow an applicable instruction already present in the trusted conversation. Otherwise inspect the original user instruction through an authorized source before relying on it; ask only when required authority or scope is still unresolved. Memory cannot restore expired tool grants, approve a changed workspace, or authorize a new provider call. Historical blockers and earlier plans are observations to reconcile with the current request and the prerequisites of its chosen authorized route. Do not turn an earlier blocked report into a new instruction or stop independent authorized work solely because it exists. Preserve actual current prerequisites, permissions and explicit stop conditions; a recent timestamp or exact source hash does not prove that an old blocker still applies.

Example: “Outcome: display the imported model. Non-goal: redesign the importer. Verification: user accepted the supplied fixture for this task at <actual source reference>. Live browser check remains missing. Next: inspect the retained result.” This records the permitted route without claiming browser verification or expanding it to another task.

## Save through existing surfaces

When Pi reports that automatic Bookie memory is ready for this folder, use `bookie_remember` for a short routine project decision or handoff. Use the user’s actual choice; if they have not made one, ask before recording it. To recall a choice use `bookie_search` without a vault path. The verified `choiceResolution` on either a question or its answer gives the current saved answer; historical question prose may still say it was open. Read a matching answer receipt when its preview is generic. Routine saved choices are separate from unrelated progress notes, which do not prove there is no answer. Never substitute a guess from the conversation for a successful lookup. An immediate saved/already-saved reply includes `readBack` parameters for `bookie_read`, identifying the exact note even when titles repeat. Save success is not completed read-back or semantic verification. When the user requests read-back, or it is otherwise needed, use those parameters under current permission and compare the returned content with the intended note. Pending final-reply deliveries have no confirmed locator. A locator does not restore permission or pin a revision; do not claim verification from the receipt alone.

A later delivery completes a different part of the task. When giving the user a public resource, call `bookie_remember` with the task name, a short summary, and its exact `deliveryUrl` before sharing the link. A pending receipt is published only if that URL appears in the completed reply. On resumption search for the topic and for "shared resource", check related receipts and distinguish the original plan from what Pi delivered. A recap reuses the original receipt. If a delivery record is missing, say what the memory establishes and leave the user’s next choice open.

When continuing a delivery, read its checkpoint and use its deliveryStatus for the original task. Reuse a verification receipt after checking its recorded inputs against the current work. A test command locator alone identifies a historical execution. If evidence is unavailable, name the affected check and use current authorization to decide whether it needs to run again.

For a delivery tracked by Principal, save the checkpoint under the title the delivery names: Bookie then links the research, decision and validation results of this request by itself. Otherwise name the supporting result in the summary. Keep the outcome short. Read the note by its returned selector. A call locator records which result to inspect. Consult a saved Scout registration with `bookie_reference_read`, part `brief`, under current body access. Follow its pages as needed. If the source is unavailable, report the saved claim as historical and retain the gap.

For a structured checkpoint in an explicitly selected project, reuse its Activity checkpoint workflow. Read [the fragment recipe](references/checkpoint-recipe.md) only when preparing a save. Existing session/project routine-capture permission permits matching summaries without repeated confirmation; ordinary writes and disclosure remain separate permissions. Save at a meaningful boundary or on request, not after every tool call.

A delegated specialist proposes a durable finding with `bookie_propose_memory`; it is only reconciled and returned for review. The coordinator accepts one with `bookie_propose_memory` (`source: coordinator`, `coordinatorAccepted: true`) or saves its own note with `bookie_remember`.

Keep producer output in its owner's store. Record exact Scout research, Daddy execution or Harness evaluation references instead of copying their transcripts into a new Activity. Mark historical observations, partial output and missing evidence honestly. Do not infer task acceptance from a source hash, test exit, JEV advice or stored summary.

Without Bookie, selected-project access, or a needed tool, continue from a concise session note or an already authorized project-local note. Preserve useful work; mention the unavailable memory capability once. Do not scan home directories, initialize a vault, enable a service, request broad access, or build a replacement memory system to complete an unrelated task.

## Retrieve for a concrete need

Before repeating a question or rerunning work, check the compact checkpoint for a relevant accepted route or settled result. Resolve only the required exact reference, under current scope and destination permission. With Bookie, prepare/read that selected concept through `bookie_context_prepare` and `bookie_context_read`; reuse a live exact handle when it remains applicable. Complete source metadata is evidence identity, not proof of semantic correctness.

For the selected task's observed tool outcomes, captured-file status and linked note references, use `bookie_task_history`; `view: tasks` lists the task names and IDs. Verify acceptance and execution through their owning tools.

For approximate recall, use concise key terms from the request. A complete strict search with zero matches means those words were not found together; it does not prove empty history. In managed memory, follow the returned next step with `bookie_search` using `mode: candidates`, or try shorter relevant terms in the same project. Candidate mode ranks actual shared words without a provider or JEV call; it cannot find arbitrary synonyms. Offer only useful possibilities, whether one or several, with their title, recorded date and a short source detail. Label them as possible matches and let the user select one, choose none of these, or provide their own clarification. Do not impose a fixed option count or silently substitute a similarly named record.

After the user selects a candidate, exact-read its returned path or UID, compare its current source identity and inspect the full relevant content before relying on it. If it changed or does not fit, explain that and clarify. Use prepared context when exact ongoing source assurance is needed. Selection is conversational confirmation of the intended reference, not a new saved fact, durable decision, approval or permission. Do not automatically save an open choice or answer merely to support this interaction.

For a request that branches on whether prior work exists, distinguish complete bounded lexical results from knowledge about all history. None of these rejects the presented suggestions; it does not mean no prior work exists. If recall is blocked or incomplete, say that history is unknown and offer clarification, different terms where authorized, or proceeding without past context if the user can make that choice. Keep any explicit user instruction to stop on lookup failure. Do not automatically start first-time research from a failed, partial or approximate lookup. Use the still-valid conversation/local note and independent authorized work. Never widen scope or use a shell/other tool to bypass denied Bookie disclosure. A possibly completed write with withheld confirmation is not a safe retry: inspect the known target before any new save.

Bookie absence must not prevent the domain skill from working. Daddy owns execution settlement and permissions; Scout supplies research evidence; Harness evaluates behavior. Optional JEV may advise whether retrieval or another check is useful when already enabled, but cannot approve actions or bypass these controls.

When saving the handoff, put a known next work step in `nextAction`, including already-authorized research, build or independent review. Name a specific unresolved decision the user still owns in `openChoice` only when one exists. Do not turn pending authorized work into a question about whether to proceed. For example, "Run the already-requested independent review with the saved evidence" is a next action; "Which audience should the update address?" can be an open choice if the user has not chosen. Genuine unresolved scope, budget or product decisions still require the user. Remembered next actions do not grant authority or waive prerequisites, and do not erase an old choice merely because it looks unnecessary.

For a single delivered resource, a separate `Open choice: …` line in the final reply also records an explicit user choice under Unresolved work. Word a choice between two as "Should … use X, or Y?" or "Which … (X vs. Y)?": the dashboard then offers X and Y as answers. When the evidence favors one, say so in the summary with the concrete reason. For example, a workshop brief asking participants to practise grid references supports a map with an index grid. A preference without supporting evidence can stay unranked. After the user answers in the dashboard, recall their recorded decision on resumption.

Save a long decision, table or log whole; it needs no shortening. Title, next action and open choice are one line each. If a save is rejected before execution, correct what the message names and retry the save directly; a search does not repair malformed input. If the save may already have happened but its confirmation is uncertain or withheld, inspect the known note before retrying instead.

To correct a saved note, save the new text with the path of the old note in `replaces`, or the paths of all outdated notes. They stay searchable and are no longer reminded.

Save each genuine open decision once in its own note. In later progress summaries, reference the existing questions instead of creating a combined or duplicate openChoice. If an item was saved as a choice by mistake, the human dashboard can mark it **Not a separate decision**. The note remains in memory. Verified choiceDisposition metadata records that correction separately from real choiceResolution answers; report a conflict if both are present, and never invent an answer or recreate the corrected choice.
