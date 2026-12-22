import { notifyWork } from "./follow-up.js";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { Type } from "typebox";
import {
  type ExtensionContext,
  defineTool,
  withFileMutationQueue,
} from "@earendil-works/pi-coding-agent";
import {
  containsDetectedSecret,
  createCheckpointWithPolicy,
  inspectConcept,
  loadConcept,
} from "pi-bookie-core";
import { prepareManagedActivity } from "./managed-activity.js";
import type { createManagedMemory } from "./managed-memory.js";
import type { createDisclosureAuthority } from "./disclosure-authority.js";
import type { createCaptureAuthority } from "./capture-authority.js";
import type { createBookieContextFilter } from "./context-filter.js";

import {
  choiceGuidance,
  markedOpenChoice,
  validOpenChoice,
  type ChoiceRecommendation,
} from "./open-choice.js";
import { isDeliveryUrl } from "./delivery-url.js";
import { registerDeliveryHandoff } from "./delivery-handoff.js";
import {
  deliveryForCheckpoint,
  evidenceKinds,
  isScoutCheckpointEvidence,
  registeredDelegate,
  selectCheckpointEvidence,
  validEvidenceSelection,
  type CheckpointEvidence,
  type EvidenceSelection,
} from "./checkpoint-evidence.js";
import type { registerProducerBridge } from "./producer-bridge.js";
import { registerCheckpointScout } from "./scout-checkpoint-source.js";
import { REMEMBER_INPUT_ERROR } from "./output-guard.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface ProjectNote extends EvidenceSelection {
  title: string;
  summary: string;
  nextAction?: string;
  doneWhen?: string;
  after?: string;
  deliveryUrl?: string;
  openChoice?: string;
  choiceOptions?: string[];
  choiceRecommendation?: ChoiceRecommendation;
}

function checkNote(note: ProjectNote): boolean {
  return (
    Object.keys(note).every((key) =>
      [
        "title",
        "summary",
        "evidenceCallIds",
        "includeEvidence",
        "nextAction",
        "doneWhen",
        "after",
        "deliveryUrl",
        "openChoice",
        "choiceOptions",
        "choiceRecommendation",
      ].includes(key),
    ) &&
    typeof note.title === "string" &&
    note.title.trim().length > 0 &&
    note.title.length <= 120 &&
    !/[\r\n]/u.test(note.title) &&
    typeof note.summary === "string" &&
    note.summary.trim().length > 0 &&
    validEvidenceSelection(note) &&
    note.summary.length <=
      (note.includeEvidence || note.evidenceCallIds ? 4000 : 2000) &&
    !containsDetectedSecret(note.title + "\n" + note.summary) &&
    // Next actions use the same bounded, non-sensitive line shape, not choice semantics.
    (note.nextAction === undefined || validOpenChoice(note.nextAction)) &&
    (note.doneWhen === undefined ||
      (!!note.nextAction && validOpenChoice(note.doneWhen))) &&
    (note.after === undefined ||
      (!!note.nextAction &&
        typeof note.after === "string" &&
        /^w-[a-f0-9]{32}$/u.test(note.after))) &&
    (note.openChoice === undefined || validOpenChoice(note.openChoice)) &&
    ((note.choiceOptions === undefined &&
      note.choiceRecommendation === undefined) ||
      (note.openChoice !== undefined &&
        !!choiceGuidance(
          note.choiceOptions,
          note.choiceRecommendation,
          note.summary,
          note.deliveryUrl,
        ))) &&
    (note.deliveryUrl === undefined || isDeliveryUrl(note.deliveryUrl))
  );
}

export function rememberTool(
  pi: ExtensionAPI,
  managed: ReturnType<typeof createManagedMemory>,
  capture: ReturnType<typeof createCaptureAuthority>,
  disclosure: ReturnType<typeof createDisclosureAuthority>,
  filter: ReturnType<typeof createBookieContextFilter>,
  noteLink?: (
    ctx: ExtensionContext,
  ) => ((path: string, digest: string) => Promise<void>) | undefined,
  checkCheckpointSource?: (
    ctx: ExtensionContext,
    id: string,
    part: "final" | "brief",
    signal?: AbortSignal,
  ) => Promise<boolean>,
  captureResult?: ReturnType<
    typeof registerProducerBridge
  >["captureCheckpointResult"],
) {
  async function bind(ctx: ExtensionContext) {
    const selected = await managed.get(ctx);
    if (
      !selected ||
      !capture.selectManaged(selected) ||
      !disclosure.canManage()
    )
      throw Error();
    const ticket = await disclosure.capture(
      selected.vault.root,
      ctx,
      "canonical",
    );
    const assertCurrent = async () => {
      await ticket.assertCurrent();
      await capture.assertManaged(selected);
    };
    const linkToTask = noteLink?.(ctx);
    async function save(
      note: ProjectNote,
      signal?: AbortSignal,
      onMutation?: () => void,
      baseline?: ReturnType<typeof selectCheckpointEvidence>,
      delivery?: ReturnType<typeof deliveryForCheckpoint>,
    ) {
      if (!checkNote(note)) throw Error();
      const { title, summary, deliveryUrl, nextAction, doneWhen, after } = note;
      const legacyChoice = markedOpenChoice(summary, true);
      const choice = note.openChoice?.trim() ?? legacyChoice;
      const guidance = note.choiceOptions?.length
        ? choiceGuidance(
            note.choiceOptions,
            note.choiceRecommendation,
            summary,
            deliveryUrl,
          )
        : undefined;
      const guard = async () => {
        await assertCurrent();
        signal?.throwIfAborted();
        if (
          !isDeepStrictEqual(deliveryForCheckpoint(ctx, title), delivery) ||
          (baseline &&
            !isDeepStrictEqual(
              selectCheckpointEvidence(
                ctx,
                note,
                !!delivery && (!note.evidenceCallIds || !!note.includeEvidence),
              ),
              baseline,
            ))
        )
          throw Error("The active evidence selection changed.");
      };
      await guard();
      const attached: Array<CheckpointEvidence & { registrationId?: string }> =
        [];
      const gaps = new Set(
        baseline?.status === "selected" ? baseline.missing : [],
      );
      for (const evidence of baseline?.status === "selected"
        ? baseline.sources
        : []) {
        if (!isScoutCheckpointEvidence(evidence)) {
          let registrationId: string | undefined;
          if (evidence.executionId && evidence.role) {
            const cwd = await realpath(ctx.cwd);
            registrationId = registeredDelegate(evidence, cwd, ticket);
            const registered = ticket.controls.registrations.some(
              ({ record }) =>
                record.producer === "pi-daddy" &&
                record.owner.cwd === cwd &&
                record.owner.sessionId === evidence.sessionId &&
                record.executionId === evidence.executionId,
            );
            if (!registered && delivery && captureResult) {
              const grant = await capture.referenceGrant();
              if (
                grant &&
                grant.vault.root === ticket.root &&
                grant.project.path === ticket.scope.project.path &&
                grant.project.sourceHash === ticket.scope.project.sourceHash
              ) {
                try {
                  await captureResult(
                    ctx,
                    grant,
                    evidence.callId,
                    evidence.executionId,
                    guard,
                  );
                  const current = await disclosure.capture(
                    ticket.root,
                    ctx,
                    "registry",
                  );
                  registrationId = registeredDelegate(evidence, cwd, current);
                  await current.assertCurrent();
                } catch {
                  registrationId = undefined;
                }
                await guard();
              }
            }
          }
          attached.push(
            registrationId ? { ...evidence, registrationId } : evidence,
          );
          if (
            evidence.kind === "research" ||
            (delivery && evidence.role && !registrationId)
          )
            gaps.add(
              evidence.kind === "command" ? "validation" : evidence.kind,
            );
          continue;
        }
        const grant = await capture.referenceGrant();
        if (
          grant &&
          grant.vault.root === ticket.root &&
          grant.project.path === ticket.scope.project.path &&
          grant.project.sourceHash === ticket.scope.project.sourceHash
        ) {
          let registration;
          try {
            registration = await registerCheckpointScout(
              pi,
              ctx,
              evidence,
              grant,
              guard,
              signal,
            );
          } catch (error) {
            if (!delivery) throw error;
            await guard();
          }
          if (registration) {
            attached.push({
              ...evidence,
              registrationId: registration.registrationId,
            });
            continue;
          }
        }
        gaps.add("research");
      }
      await guard();
      const unavailable: string[] = [];
      if (delivery && checkCheckpointSource) {
        for (const source of attached) {
          if (
            source.registrationId &&
            !(await checkCheckpointSource(
              ctx,
              source.registrationId,
              source.kind === "research" ? "brief" : "final",
              signal,
            ))
          ) {
            unavailable.push(source.registrationId);
          }
        }
        await guard();
      }
      const missing = [...gaps].sort();
      const evidenceText = [
        ...(delivery
          ? [
              `Prior delivery. Use principal_delivery with action=status, sourceSessionId=${delivery.sourceSessionId}, deliveryId=${delivery.deliveryId}.`,
            ]
          : []),
        ...(deliveryUrl ? [deliveryUrl] : []),
        ...attached.map(
          (source) =>
            `${source.kind}: ${source.tool}${source.role ? " " + source.role : ""} (${source.status}); Pi session ${source.sessionId}, call ${source.callId}.` +
            (source.verification
              ? ` Inspect principal_workflow verification for task ${source.verification.task}, step ${source.verification.step}, attempt ${source.verification.attempt}. Match receipt SHA-256 ${source.verification.sha256}.`
              : "") +
            (source.registrationId
              ? ` Registered source ${source.registrationId}; use bookie_reference_read part ${source.kind === "research" ? "brief" : "final"} under current access.`
              : " Historical call locator; outcome and body access require separate evidence."),
        ),
        ...unavailable.map(
          (id) =>
            `Registered source ${id}: body unavailable under current access at save time.`,
        ),
        ...missing.map((kind) => `${kind}: no available source linked.`),
      ].join("\n");
      const hash = createHash("sha256")
        .update(
          JSON.stringify([
            ticket.scope.project.uid,
            title,
            summary,
            ...(delivery ? [{ delivery, unavailable }] : []),
            ...(deliveryUrl ? [deliveryUrl] : []),
            ...(choice && choice !== legacyChoice
              ? [{ openChoice: choice }]
              : []),
            ...(guidance ? [{ choiceGuidance: guidance }] : []),
            ...(nextAction ? [{ nextAction }] : []),
            ...(doneWhen || after ? [{ doneWhen, after }] : []),
            ...(attached.length || missing.length
              ? [{ evidence: attached, missing }]
              : []),
          ]),
        )
        .digest("hex");
      const path = posix.join(
        posix.dirname(ticket.scope.project.path),
        "activities",
        "note-" + hash.slice(0, 32) + ".md",
      );
      const uid = "ACT-0" + hash.slice(0, 25).toUpperCase();
      const prepared = await prepareManagedActivity(
        ticket.root,
        {
          path,
          uid,
          project: ticket.scope.project.path,
          title,
          ...(choice ? { tags: ["open-choice"] } : {}),
          fields: {
            ...(guidance ? { choice_guidance: guidance } : {}),
            ...(delivery ? { delivery_checkpoint: delivery } : {}),
            ...(attached.length ? { checkpoint_evidence: attached } : {}),
          },
          sections: {
            outcome: deliveryUrl
              ? "Pi shared this resource with the user. " + summary
              : summary,
            ...(evidenceText ? { evidence: evidenceText } : {}),
            ...(choice ? { "unresolved-work": choice } : {}),
            ...(nextAction ? { "next-action": nextAction } : {}),
            ...(doneWhen || after
              ? {
                  validation: [
                    ...(after ? ["Prerequisite " + after] : []),
                    ...(doneWhen ? ["Required check. " + doneWhen] : []),
                  ].join("\n"),
                }
              : {}),
          },
        },
        ctx.sessionManager.getSessionId(),
        signal,
      );
      if (!prepared.ok) throw Error();
      // The same title and summary retry the same record. An edited or suppressed
      // existing record must never be overwritten or confirmed as a match.
      const readExisting = async () => {
        const found = await inspectConcept(
          ticket.root,
          { path },
          {
            maxContentBytes: baseline ? 32000 : 16000,
            ...(signal ? { signal } : {}),
          },
        );
        if (!found.ok) {
          if (found.reason === "not-found") return false;
          throw Error();
        }
        if (
          !ticket.allows(found) ||
          found.uid !== uid ||
          found.handling !== "ordinary" ||
          found.type !== "Activity" ||
          found.sourceTruncated
        )
          throw Error();
        const loaded = loadConcept(Buffer.from(found.sourceText), {
          file: path,
        });
        if (!loaded.ok || loaded.concept.frontmatter.title !== title)
          throw Error();
        const bookie = loaded.concept.frontmatter.bookie;
        if (
          typeof bookie !== "object" ||
          !bookie ||
          Array.isArray(bookie) ||
          !isDeepStrictEqual(
            "delivery_checkpoint" in bookie
              ? bookie.delivery_checkpoint
              : undefined,
            delivery,
          ) ||
          !isDeepStrictEqual(
            "checkpoint_evidence" in bookie
              ? bookie.checkpoint_evidence
              : undefined,
            attached.length ? attached : undefined,
          ) ||
          !isDeepStrictEqual(
            "choice_guidance" in bookie ? bookie.choice_guidance : undefined,
            guidance,
          )
        )
          throw Error();
        const existing = loaded.concept.bodyText.trim();
        const expected = prepared.preview.bodyText.trim();
        if (existing === expected) return true;
        // Before structured choices, this same content-addressed note already
        // stored the question in Outcome. Verify its complete previous-format
        // body before accepting a retry without mutating the immutable note.
        const oldSection = "\n# Unresolved work\n\n";
        if (
          !legacyChoice ||
          legacyChoice !== choice ||
          existing !==
            expected.replace(
              oldSection + choice + "\n\n# Next action",
              oldSection +
                "No additional information recorded.\n\n# Next action",
            )
        )
          throw Error();
        return true;
      };
      const outcome = await withFileMutationQueue(
        resolve(ticket.root, path.slice(1)),
        async () => {
          await guard();
          if (await readExisting()) return "already saved";
          onMutation?.();
          const result = await createCheckpointWithPolicy(
            prepared.publication,
            { assertAuthority: guard, ...(signal ? { signal } : {}) },
          );
          if (!result.ok) {
            if (
              !result.changedPaths.length &&
              result.diagnostics.some(
                (d) =>
                  d.code === "MUTATION-TARGET" ||
                  d.code === "MUTATION-CONFLICT",
              ) &&
              (await readExisting())
            )
              return "already saved";
            throw Error();
          }
          if (result.redacted) throw Error();
          if ((baseline || delivery) && !(await readExisting())) throw Error();
          return "saved";
        },
      );
      await guard();
      if (linkToTask) {
        try {
          const actual = await inspectConcept(
            ticket.root,
            { path },
            { maxContentBytes: 1 },
          );
          if (actual.ok && ticket.allows(actual))
            await linkToTask(path, actual.source.sourceHash);
        } catch {
          /* The canonical note receipt survives optional task linking. */
        }
      }
      await managed.refreshDashboard(ctx);
      await guard();
      const director =
        nextAction && managed.isAutoEnabled(ctx)
          ? await notifyWork(
              pi,
              ctx,
              ticket,
              path,
              nextAction,
              guard,
              doneWhen,
              after,
            )
          : undefined;
      if (nextAction) await guard();
      return {
        status: outcome,
        ...(director
          ? { director }
          : nextAction
            ? {
                scheduling:
                  "Saved in Bookie. Scheduling unconfirmed. Do not claim this task is assigned.",
              }
            : {}),
        readBack: { selector: "path" as const, value: path },
        ...(delivery
          ? {
              deliveryCheckpoint: delivery,
              readBackVerified: true,
              unavailableSources: unavailable,
            }
          : {}),
        ...(baseline ? { evidence: attached, missingEvidence: missing } : {}),
      };
    }
    return { assertCurrent, save };
  }

  const deliveries = registerDeliveryHandoff(pi, bind);
  return defineTool({
    name: "bookie_remember",
    label: "Remember project note",
    description:
      "Save a bounded routine project decision or outcome as untrusted project context. Schema validation enforces the limits; correct a rejected input and retry. For a completed task, link receipts with includeEvidence. Put a known work step in nextAction; use openChoice only for a decision the user still owns, once per decision. Neither grants permission. A saved reply's readBack gives exact bookie_read parameters. If a save may have happened without confirmation, recall the note before retrying; on recall, reuse saved receipts. Exclude personal information, private sources and credentials.",
    parameters: Type.Object(
      {
        title: Type.String({ minLength: 1, maxLength: 120 }),
        summary: Type.String({
          minLength: 1,
          maxLength: 4000,
          description: "Short paragraph; 2000 max, 4000 with evidence.",
        }),
        includeEvidence: Type.Optional(
          Type.Array(Type.Enum([...evidenceKinds]), {
            minItems: 1,
            maxItems: 3,
            uniqueItems: true,
            description:
              "Link observed receipts from this request; ambiguity returns choices first.",
          }),
        ),
        evidenceCallIds: Type.Optional(
          Type.Array(Type.String({ minLength: 1, maxLength: 192 }), {
            minItems: 1,
            maxItems: 6,
            uniqueItems: true,
            description:
              "Exact observed Pi call or settled delegate operation IDs.",
          }),
        ),
        nextAction: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 240,
            description:
              "Known next work step, including already-authorized work.",
          }),
        ),
        doneWhen: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 240,
            description:
              "For nextAction, the observable completion condition still to verify.",
          }),
        ),
        after: Type.Optional(
          Type.String({
            pattern: "^w-[a-f0-9]{32}$",
            description:
              "For an ordered nextAction, the prerequisite's existing director.id from the same project. Wait for verification.",
          }),
        ),
        openChoice: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 240,
            description:
              "Concrete unresolved user-owned decision; not for authorized work.",
          }),
        ),
        choiceOptions: Type.Optional(
          Type.Array(Type.String({ minLength: 1, maxLength: 120 }), {
            maxItems: 8,
            uniqueItems: true,
            description: "Real alternatives for openChoice.",
          }),
        ),
        choiceRecommendation: Type.Optional(
          Type.Object(
            {
              option: Type.String({ minLength: 1, maxLength: 120 }),
              reason: Type.String({ minLength: 1, maxLength: 240 }),
              evidence: Type.String({
                minLength: 1,
                maxLength: 240,
                description: "Exact quote from summary, or the deliveryUrl.",
              }),
            },
            {
              additionalProperties: false,
              description:
                "Only when a saved fact or delivered URL supports it.",
            },
          ),
        ),
        deliveryUrl: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 2000,
            description:
              "Public HTTPS resource you will share in the final reply; recorded once it appears there.",
          }),
        ),
      },
      {
        // No top-level anyOf (1.4.1): on a local OpenAI-compatible server every call arrived with no arguments while
        // there was one, likely because the server's grammar kept only that rule. checkNote keeps the summary to
        // 2000 characters without selected evidence.
        additionalProperties: false,
      },
    ),
    async execute(callId, params, signal, _onUpdate, ctx) {
      const invalid = Error(REMEMBER_INPUT_ERROR);
      let entered = false;
      try {
        const scope = await bind(ctx);
        await scope.assertCurrent();
        signal?.throwIfAborted();
        if (!checkNote(params)) throw invalid;
        const note = {
          ...params,
          ...(params.doneWhen === undefined
            ? {}
            : { doneWhen: params.doneWhen.trim() }),
          title: params.title.trim(),
          summary: params.summary.trim(),
          ...(params.nextAction === undefined
            ? {}
            : { nextAction: params.nextAction.trim() }),
        };
        const delivery = deliveryForCheckpoint(ctx, note.title);
        const selection =
          delivery || note.evidenceCallIds || note.includeEvidence
            ? selectCheckpointEvidence(
                ctx,
                note,
                !!delivery && (!note.evidenceCallIds || !!note.includeEvidence),
              )
            : undefined;
        if (selection?.status === "evidence-selection-needed") {
          const result = {
            content: [
              { type: "text" as const, text: JSON.stringify(selection) },
            ],
            details: selection,
          };
          filter.remember(callId, result, scope.assertCurrent);
          return result;
        }
        const receipt = note.deliveryUrl
          ? {
              status: deliveries.stage(
                callId,
                ctx,
                {
                  save: (resource, token) =>
                    scope.save(resource, token, undefined, selection, delivery),
                },
                {
                  ...note,
                  deliveryUrl: note.deliveryUrl,
                },
              ),
            }
          : await scope.save(
              note,
              signal,
              () => {
                entered = true;
              },
              selection,
              delivery,
            );
        const result = {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(receipt),
            },
          ],
          details: receipt,
        };
        filter.remember(callId, result, scope.assertCurrent);
        return result;
      } catch (error) {
        if (error === invalid) throw error;
        if (signal?.aborted)
          throw new DOMException("Bookie request was aborted.", "AbortError");
        // eslint-disable-next-line preserve-caught-error -- Provider and filesystem failures are private.
        throw Error(
          entered
            ? "Bookie could not confirm the save. Recall this note before retrying."
            : "Routine memory is unavailable. This workspace needs current Pi Daddy Auto and Bookie capture and disclosure authority.",
        );
      }
    },
  });
}
