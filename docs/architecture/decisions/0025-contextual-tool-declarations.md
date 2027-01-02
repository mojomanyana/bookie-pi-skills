# ADR-0025. Declare rarely needed Bookie tools when the session needs them

## Status

Accepted for BK-055 by the operator's request of 2026-11-30 to reduce Bookie's fixed per-request context without removing capability.

## Context

Every Bookie tool is registered with Pi's `deferred` exposure. Since 1.2.0 the extension then activated seven of them on every session and prompt, so all seven declarations were sent with every model request. A recorded first request from Pi 1.6.1 with the five ecosystem packages attributed about 2,100 o200k_base tokens to Bookie, about 1,700 of them in three declarations: `bookie_remember` (834), `bookie_propose_memory` (349) and `bookie_reference_read` (153), plus `bookie_task_history` (89).

Pi does not activate `tool_search` or `codemode` by default, so a deferred tool that Bookie does not activate cannot be declared to the model at all. It remains callable by another tool (`ctx.executeTool`) whether active or not; Pi Daddy's parent-run proxy uses that path for specialists' `bookie_search`, `bookie_read` and `bookie_propose_memory` calls and checks callability, not activation.

## Decision

1. `bookie_search`, `bookie_remember`, `bookie_read` and `bookie_checkpoint` stay declared from the first request.
2. `bookie_reference_read`, `bookie_task_history` and `bookie_propose_memory` stay registered and callable but are declared only once the session shows a need. Activation is deterministic and only adds tools:
   - a user prompt or any tool result whose text names one of them (for example a loaded `bookie-continuity` or Principal skill, a saved note's "use bookie_reference_read" evidence line, or a delegation result);
   - a non-error `bookie_search` or `bookie_read` result, which declares `bookie_reference_read` and `bookie_task_history`;
   - a tool result produced by one of them, including a nested call another tool made (a specialist's proposal through Daddy's proxy declares `bookie_propose_memory` for the coordinator);
   - on session start and before each prompt, the same rules applied to the current branch, including recorded `nestedCalls`, so a resumed session declares what it already needed.
   Pi 1.6 declares a newly activated tool in a system message appended before the next request; the first request's declarations are not rewritten, so the cached prefix stays valid. This also needs Bookie's filter for its own results to run on `context_with_system`: when a `context` hook returns a changed list, Pi moves all later declarations to the front of the request.
3. Tool descriptions keep only behavior the schema cannot express. Field limits live in `maxLength`/`anyOf`; runtime validation remains authoritative and its fixed error text names the limits after a rejection.

## Consequences

- The recorded first request carries about 850 fewer Bookie tokens (o200k_base proxy); see [BK-055 evidence](../../planning/evidence/BK-055.md).
- A model that needs a deferred tool without any of the triggers above cannot see it in that request. The skill text names every contextual tool so loading it is enough; asking for the tool by name also works.
- Authority is unchanged: trust, disclosure and approval are still checked when a tool runs. Untrusted retrieved text can cause a declaration, but only of a tool that was always declared before this change.
- Other deferred Bookie tools (`bookie_write`, `bookie_validate`, `bookie_export`, `bookie_context_prepare`, `bookie_context_read`) keep their existing reach: callable by other tools, declared only through `tool_search` or `codemode` when the operator enables them.

## Amendment for pi-bookie 1.6.0-v4.3

Only `bookie_search` and `bookie_remember` stay declared from the first request. `bookie_read` is declared with the first project reminder, because it names the paths of notes, and after a successful lookup. `bookie_checkpoint` joins the contextual tools. A lookup no longer declares `bookie_reference_read` and `bookie_task_history`; the other rules of point 2 still do.

## Rollback

`PI_BOOKIE_EAGER_TOOLS=1` declares all seven from the first request again. `PI_BOOKIE_DEFER_TOOLS=1` keeps its existing meaning: Bookie activates nothing. Neither changes canonical data.
