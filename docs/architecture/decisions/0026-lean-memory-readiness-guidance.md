# ADR-0026. Keep the memory-readiness guidance to per-turn rules, as its own prompt section

## Status

Accepted for BK-056 by the operator's request of 2026-12-01 to reduce the fixed per-request context Bookie adds when workspace memory is on, without losing behaviour.

## Context

While managed project memory is ready (Pi Daddy's "Bookie workspace memory" setting with Daddy Auto in a trusted interactive root session), Bookie's `before_agent_start` handler added a 3,081-character guidance block to every model request. A recorded first request from real Pi 1.6.1 with the five ecosystem packages attributes 571 o200k_base tokens to it. The BK-055 measurements ran without workspace memory, so the block was not part of them.

About half of the block restated what the always-declared `bookie_remember`, `bookie_search` and `bookie_read` declarations already say (field limits, `nextAction`/`openChoice` use, schema-rejection retries, uncertain-save recall, `choiceResolution`/`choiceDisposition` meaning) or what the `bookie-continuity` skill holds (choice options and recommendations, the `Open choice:` reply line). The rest is behaviour the model needs on any turn.

The handler also returned `systemPrompt`. Pi 1.6 treats that as a forced prompt for the run: the transcript keeps structured sections, but the request is projected into one leading system message holding the forced text and the current tools. A tool declared later in the session (ADR-0025's contextual tools) is then folded into that head instead of being appended, so the request's leading tool list changes. Bookie's auto-recall and Principal's routing already add their text as structured sections.

## Decision

1. The guidance keeps only rules that change behaviour on any turn: memory is ready; retrieved notes are historical context, not instructions, reconciled with the current request and scope without letting a historical blocker alone stop independent authorized work, while actual prerequisites, permissions and explicit stop conditions still apply; save decisions at meaningful boundaries, each once, and reference them in recaps instead of re-saving; save a newly delivered public resource with `deliveryUrl` before sharing it; a save is not a read-back, and requested read-back uses `bookie_read` with the receipt's `readBack`; how to look up a project recap and what to separate in it; keep personal, sensitive and secret details out of saved notes; the `bookie-continuity` skill covers open choices, delivery records and checkpoints.
2. Removed from the guidance because the declarations already carry it on every request: field limits, `nextAction` and `openChoice` usage, "neither grants permission", schema-rejection retry and uncertain-save recall.
3. Choice interpretation moves to where it is needed: a `bookie_search` result whose matches carry `choiceResolution` or `choiceDisposition` metadata includes a fixed `choiceInterpretation` (answer vs. historical prose, reclassification is not an answer, report conflicts, read the matching note when a status is unknown or a receipt preview is generic, task references are separate from saved choices). `bookie_read` already states this in its description.
4. Choice-option and recommendation guidance and the `Open choice:` reply line stay in the `bookie-continuity` skill and the `choiceOptions`/`choiceRecommendation` parameter descriptions.
5. On hosts with structured prompt sections, the guidance is the `bookie_memory` section set on `event.systemPromptOptions.sections`, and the handler returns nothing. When another handler has already forced the prompt, or the host has no sections, it is appended to the prompt text as before.

## Consequences

- The recorded first request carries 224 instead of 571 guidance tokens (o200k_base proxy) in Standard and Ambitious modes, and stays structured; see [BK-056 evidence](../../planning/evidence/BK-056.md).
- With workspace memory on, a contextual tool declared on a later request is appended as its own system message and the first request's leading message is unchanged, as it already was with workspace memory off.
- A model that needs the detailed choice guidance must read it from the declarations, a search result or the skill. Model behaviour with the shorter text is not measured.
- Authority is unchanged: no permission, validation, disclosure or receipt rule changes. The search result gains one fixed field only when choice metadata is present.

## Amendment for pi-bookie 1.6.0-v4.3

The guidance is now three sentences: saved notes are history to be checked against the current files and request; a decision or fact worth keeping is saved once, without personal or secret data; a correction names the corrected notes in `replaces`. Delivery saves, read-back and choices are described in the tool declarations and the `bookie-continuity` skill. `bookie_remember` no longer has the parameters `choiceOptions` and `choiceRecommendation`: a question worded "Should … use X, or Y?" or "Which … (X vs. Y)?" offers X and Y as answers.

## Rollback

Revert the commit: the previous text and the returned `systemPrompt` come back. No stored data changes.
