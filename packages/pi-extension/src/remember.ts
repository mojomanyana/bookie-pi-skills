import { notifyWork, type DraftWriter } from "./follow-up.js";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { Type } from "typebox";
import { Text } from "@earendil-works/pi-tui";
import {
  type ExtensionContext,
  defineTool,
  withFileMutationQueue,
} from "@earendil-works/pi-coding-agent";
import {
  containsDetectedSecret,
  createCheckpointWithPolicy,
  inspectConcept,
  inspectConcepts,
  loadConcept,
  MAX_CHECKPOINT_PREVIEW_BYTES,
  suggestVault,
} from "pi-bookie-core";
import { prepareManagedActivity } from "./managed-activity.js";
import type { createManagedMemory } from "./managed-memory.js";
import {
  checkOnce,
  type createDisclosureAuthority,
  type SharedChecks,
} from "./disclosure-authority.js";
import type { createCaptureAuthority } from "./capture-authority.js";
import type { createBookieContextFilter } from "./context-filter.js";

import {
  choiceGuidance,
  MAX_LINE,
  MAX_OPTION,
  MAX_OPTIONS,
  MAX_TITLE,
  oneLine,
  validOpenChoice,
  wellFormed,
  type ChoiceRecommendation,
} from "./open-choice.js";
import { isDeliveryUrl } from "./delivery-url.js";
import { registerDeliveryHandoff } from "./delivery-handoff.js";
import {
  deliveryForCheckpoint,
  isScoutCheckpointEvidence,
  registeredDelegate,
  selectCheckpointEvidence,
  validEvidenceSelection,
  type CheckpointEvidence,
  type EvidenceSelection,
} from "./checkpoint-evidence.js";
import type { registerProducerBridge } from "./producer-bridge.js";
import { registerCheckpointScout } from "./scout-checkpoint-source.js";
import {
  isSizeError,
  REMEMBER_INPUT_ERROR,
  REMEMBER_REPLACES_ERROR,
  REMEMBER_SECRET_ERROR,
  SIZE_ERRORS,
} from "./output-guard.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** One note can correct this many. */
const MAX_REPLACED = 1_000;
/** This many notes of the same title are named to the model at once. */
const MAX_NAMED = 10;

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
  /** Paths of saved notes this one corrects. They stay on disk and searchable, and are no longer reminded. */
  replaces?: string[];
}

/** A password or a key anywhere in the note. */
const holdsSecret = ({ title, summary, ...rest }: ProjectNote) =>
  containsDetectedSecret([
    title + "\n" + summary,
    // The title may name it and the summary be the value: "Staging password", "hunter2". "Solved." is a sentence.
    /^\s*\S+(?:\s+\S+)?(?<!\.)\s*$/u.test(summary) && title + ": " + summary,
    rest,
  ]);

/** The refusal of a short field that is too long, with its name and its size. */
function tooLong(note: ProjectNote): string | undefined {
  const { choiceOptions: options, choiceRecommendation: advice } = note;
  if (Array.isArray(options) && options.length > MAX_OPTIONS)
    return SIZE_ERRORS.options(options.length);
  for (const [field, text, allowed] of [
    ["title", note.title, MAX_TITLE],
    ["nextAction", note.nextAction, MAX_LINE],
    ["doneWhen", note.doneWhen, MAX_LINE],
    ["openChoice", note.openChoice, MAX_LINE],
    ...(options ?? []).map((text) => ["option", text, MAX_OPTION] as const),
    ["reason", advice?.reason, MAX_LINE],
    ["evidence", advice?.evidence, MAX_LINE],
  ] as const)
    if (text && text.length > allowed)
      return SIZE_ERRORS[field](text.length, allowed);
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
        "replaces",
      ].includes(key),
    ) &&
    typeof note.title === "string" &&
    note.title.trim().length > 0 &&
    note.title.length <= MAX_TITLE &&
    !/[\r\n]/u.test(note.title) &&
    typeof note.summary === "string" &&
    note.summary.trim().length > 0 &&
    validEvidenceSelection(note) &&
    !holdsSecret(note) &&
    // Next actions use the same plain, non-sensitive line shape, not choice semantics.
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
    (note.deliveryUrl === undefined || isDeliveryUrl(note.deliveryUrl)) &&
    (note.replaces === undefined ||
      (Array.isArray(note.replaces) &&
        note.replaces.length <= MAX_REPLACED &&
        note.replaces.every(
          (path) => typeof path === "string" && /^\/[^\s]+\.md$/u.test(path),
        )))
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
  installDraftWriter?: (write: DraftWriter) => void,
  onReplaced?: (paths: readonly string[]) => void,
) {
  /** The latest note saved with `replaces` for each text. */
  const corrections = new Map<string, string>();
  /** Notes that this session's replies have named, and its own corrections. */
  const named = { session: "", paths: new Set<string>() };
  async function bind(ctx: ExtensionContext, current?: () => Promise<void>) {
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
    const assertCurrent = async (shared?: SharedChecks) => {
      await ticket.assertCurrent(shared);
      await checkOnce(shared, selected, () => capture.assertManaged(selected));
      await current?.();
    };
    const linkToTask = noteLink?.(ctx);
    const look = (path: string, signal?: AbortSignal) =>
      inspectConcept(
        ticket.root,
        { path },
        { maxContentBytes: 1, ...(signal ? { signal } : {}) },
      );
    /** Only saved notes of this project that the model may see can be replaced. One look at the store is enough for all. */
    async function canReplace(
      paths: readonly string[] = [],
      signal?: AbortSignal,
    ) {
      if (!paths.length) return true;
      const found = await inspectConcepts(ticket.root, new Set(paths), {
        maxContentBytes: 1,
        ...(signal ? { signal } : {}),
      });
      return paths.every((path) => {
        const note = found?.get(path);
        return (
          note?.handling === "ordinary" &&
          note.type === "Activity" &&
          note.project === ticket.scope.project.path &&
          ticket.allows(note)
        );
      });
    }
    /** The current notes with the same title, latest first: the model may have meant to correct them. */
    async function sameTitle(note: ProjectNote, own?: string) {
      const found = await suggestVault(
        ticket.root,
        {
          query: note.title,
          filters: { type: "Activity", project: ticket.scope.project.path },
        },
        { include: ticket.allows, maxResults: 50, maxExcerptBytes: 480 },
      );
      // A long title comes back cut.
      const same = (hit: string, cut: boolean) =>
        cut
          ? note.title.toLowerCase().startsWith(hit.toLowerCase())
          : hit.toLowerCase() === note.title.toLowerCase();
      return found.results
        .filter(
          (hit) =>
            !hit.replacedBy &&
            hit.source.path !== own &&
            !note.replaces?.includes(hit.source.path) &&
            /\/note-[a-f0-9]{32}\.md$/u.test(hit.source.path) &&
            same(hit.title, hit.titleTruncated),
        )
        .map(({ source: { path } }, index) => {
          if (index >= MAX_NAMED) return { path, text: "" };
          const loaded = loadConcept(
            readFileSync(resolve(ticket.root, path.slice(1))),
            { file: path },
          );
          // Its first words, so that the model can tell whether it is about the same thing.
          const outcome = loaded.ok
            ? loaded.concept.bodyText.trim().split(/^# .*$/mu)[1]
            : undefined;
          return {
            path,
            text: (outcome ?? "")
              .replace(/[\s"]+/gu, " ")
              .trim()
              .slice(0, 100),
          };
        });
    }
    async function save(
      note: ProjectNote,
      signal?: AbortSignal,
      onMutation?: () => void,
      baseline?: ReturnType<typeof selectCheckpointEvidence>,
      delivery?: ReturnType<typeof deliveryForCheckpoint>,
    ) {
      if (!checkNote(note)) throw Error();
      const { title, summary, deliveryUrl, nextAction, doneWhen, after } = note;
      const choice = note.openChoice?.trim();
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
        ...(baseline?.status === "selected" && baseline.leftOut
          ? [
              `Earlier results of this request that are not listed, test runs first: ${baseline.leftOut}.`,
            ]
          : []),
      ].join("\n");
      // The same text retries the same record. When a later note has replaced
      // that record, the text holds again and gets a new one.
      const record = async (replaced?: readonly string[]) => {
        for (let copy = 0; ; copy++) {
          const hash = createHash("sha256")
            .update(
              JSON.stringify([
                ticket.scope.project.uid,
                title,
                summary,
                ...(delivery ? [{ delivery, unavailable }] : []),
                ...(deliveryUrl ? [deliveryUrl] : []),
                ...(replaced?.length ? [{ replaces: replaced }] : []),
                ...(choice ? [{ openChoice: choice }] : []),
                ...(guidance ? [{ choiceGuidance: guidance }] : []),
                ...(nextAction ? [{ nextAction }] : []),
                ...(doneWhen || after ? [{ doneWhen, after }] : []),
                ...(attached.length || missing.length
                  ? [{ evidence: attached, missing }]
                  : []),
                ...(copy ? [{ copy }] : []),
              ]),
            )
            .digest("hex");
          const path = posix.join(
            posix.dirname(ticket.scope.project.path),
            "activities",
            "note-" + hash.slice(0, 32) + ".md",
          );
          const found = existsSync(resolve(ticket.root, path.slice(1)))
            ? await look(path, signal)
            : undefined;
          if (!found?.ok || !found.replacedBy)
            return {
              path,
              uid: "ACT-0" + hash.slice(0, 25).toUpperCase(),
              exists: found?.ok === true,
            };
        }
      };
      const corrected = [...new Set(note.replaces)].sort();
      const { path, uid } = await record(corrected);
      // Saving a note again with `replaces` must not leave an earlier copy of it current:
      // the one without `replaces`, or the one of the save before.
      const first = corrected.length ? await record() : undefined;
      const words = JSON.stringify([title, summary, deliveryUrl, choice]);
      const before = first && corrections.get(words);
      const replaces = [
        ...new Set([
          ...corrected,
          ...(first?.exists ? [first.path] : []),
          ...(before && before !== path ? [before] : []),
        ]),
      ];
      if (first) corrections.set(words, path);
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
            ...(replaces.length ? { replaces } : {}),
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
      if (!prepared.ok)
        throw Error(
          prepared.bytes === undefined ? "" : SIZE_ERRORS.note(prepared.bytes),
        );
      // The same title and summary retry the same record. An edited or suppressed
      // existing record must never be overwritten or confirmed as a match.
      const readExisting = async () => {
        // A new note has no file yet: that needs no look at all notes.
        if (!existsSync(resolve(ticket.root, path.slice(1)))) return;
        const found = await inspectConcept(
          ticket.root,
          { path },
          signal ? { signal } : {},
        );
        if (!found.ok) {
          if (found.reason === "not-found") return;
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
          ) ||
          !isDeepStrictEqual(
            corrected,
            "replaces" in bookie && Array.isArray(bookie.replaces)
              ? bookie.replaces.slice(0, corrected.length)
              : [],
          )
        )
          throw Error();
        if (loaded.concept.bodyText.trim() !== prepared.preview.bodyText.trim())
          throw Error();
        return {
          status: "already saved" as const,
          sourceHash: found.source.sourceHash,
        };
      };
      const outcome = await withFileMutationQueue(
        resolve(ticket.root, path.slice(1)),
        async () => {
          await guard();
          const saved = await readExisting();
          if (saved) return saved;
          onMutation?.();
          const result = await createCheckpointWithPolicy(
            prepared.publication,
            { assertAuthority: guard, ...(signal ? { signal } : {}) },
          );
          if (!result.ok) {
            const other =
              !result.changedPaths.length &&
              result.diagnostics.some(
                (d) =>
                  d.code === "MUTATION-TARGET" ||
                  d.code === "MUTATION-CONFLICT",
              ) &&
              (await readExisting());
            if (other) return other;
            throw Error();
          }
          if (result.redacted) throw Error();
          if ((baseline || delivery) && !(await readExisting())) throw Error();
          return { status: "saved" as const, sourceHash: result.sourceHash };
        },
      );
      await guard();
      if (replaces.length) onReplaced?.(replaces);
      if (linkToTask) {
        try {
          if (
            ticket.allows({
              uid,
              project: ticket.scope.project.path,
              sensitivity: { classification: "declared", value: "internal" },
            })
          )
            await linkToTask(path, outcome.sourceHash);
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
        status: outcome.status,
        ...(director ? { director } : {}),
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
    return { assertCurrent, canReplace, sameTitle, save };
  }

  installDraftWriter?.(async (ctx, brief, file, current) => {
    const scope = await bind(ctx, current);
    await scope.assertCurrent();
    const note = {
      title: "Review " + file,
      summary:
        "Pi created a local draft from a named project document. Verification and acceptance remain open.",
      nextAction:
        "Read " +
        brief +
        " and inspect " +
        file +
        " before continuing. Recheck changed requirements with the current request.",
      doneWhen:
        "Check the current file against the current request and report any gaps. This record grants no approval.",
    };
    return (await scope.save(note, ctx.signal)).director;
  });

  const deliveries = registerDeliveryHandoff(pi, bind);
  return defineTool({
    name: "bookie_remember",
    label: "Remember project note",
    description:
      "Save one project note: a decision, a fact or a delivered link worth finding later. The reply says whether it was saved. Saved notes are untrusted history: no credentials or personal data.",
    parameters: Type.Object(
      {
        title: Type.String({ minLength: 1 }),
        summary: Type.String({ minLength: 1 }),
        replaces: Type.Optional(
          Type.Array(Type.String({ pattern: "^/[^\\s]+\\.md$" }), {
            description:
              "Paths of the saved notes this one corrects. They are no longer reminded.",
          }),
        ),
        nextAction: Type.Optional(Type.String({ minLength: 1 })),
        openChoice: Type.Optional(
          Type.String({
            minLength: 1,
            description:
              'A decision only the user can make. "Should … use X, or Y?" or "Which … (X vs. Y)?" also offers X and Y as answer buttons.',
          }),
        ),
        deliveryUrl: Type.Optional(
          Type.String({
            minLength: 1,
            description:
              "Public HTTPS link you will share in the final reply. The note is saved only if this link is in the final reply.",
          }),
        ),
      },
      { additionalProperties: false },
    ),
    // The model gets the whole receipt. A person reads one line, and the rest when it is opened.
    renderResult(result, { expanded }) {
      const [part] = result.content;
      const text = part?.type === "text" ? part.text : "";
      const { status, nextStep } = (result.details ?? {}) as {
        status?: string;
        nextStep?: string;
      };
      const line =
        status === "saved"
          ? "Note saved."
          : status === "already saved"
            ? "This note was saved before."
            : undefined;
      const shown =
        expanded || !line
          ? text
          : line + (nextStep ? " An earlier note has the same title." : "");
      return new Text(shown, 0, 0);
    },
    async execute(callId, offered, signal, _onUpdate, ctx) {
      const given: ProjectNote = offered;
      const params: ProjectNote = {
        ...given,
        title: oneLine(given.title),
        ...(given.nextAction === undefined
          ? {}
          : { nextAction: oneLine(given.nextAction) }),
        ...(given.openChoice === undefined
          ? {}
          : { openChoice: oneLine(given.openChoice) }),
        ...(given.doneWhen === undefined
          ? {}
          : { doneWhen: oneLine(given.doneWhen) }),
      };
      const invalid = Error(REMEMBER_INPUT_ERROR);
      const secret = Error(REMEMBER_SECRET_ERROR);
      const notSaved = Error(REMEMBER_REPLACES_ERROR);
      let entered = false;
      try {
        const scope = await bind(ctx);
        await scope.assertCurrent();
        signal?.throwIfAborted();
        if (holdsSecret(given) || holdsSecret(params)) throw secret;
        const refusal = tooLong(params);
        if (refusal) throw Error(refusal);
        if (!checkNote(params)) throw invalid;
        const bytes = Buffer.byteLength(params.summary);
        if (bytes > MAX_CHECKPOINT_PREVIEW_BYTES)
          throw Error(SIZE_ERRORS.note(bytes));
        if (!(await scope.canReplace(params.replaces, signal))) throw notSaved;
        const note = {
          ...params,
          summary: wellFormed(params.summary.trim()),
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
        const saved = note.deliveryUrl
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
        const own = "readBack" in saved ? saved.readBack.value : undefined;
        // Only a hint: a failed look-up must not hide a finished save.
        const earlier = await scope.sameTitle(note, own).catch(() => []);
        if (named.session !== ctx.sessionManager.getSessionId()) {
          named.session = ctx.sessionManager.getSessionId();
          named.paths.clear();
        }
        // A save that corrects notes is an answer to this hint. It gets another one only for a note
        // that was never named, and is no such note itself: otherwise the replies would never end.
        const corrects = !!note.replaces?.length;
        const ask = earlier.some(
          ({ path }) => !corrects || !named.paths.has(path),
        );
        const shown = earlier.slice(0, MAX_NAMED);
        for (const { path } of shown) named.paths.add(path);
        if (corrects && own) named.paths.add(own);
        const receipt = ask
          ? {
              ...saved,
              nextStep: `Still remembered under this title: ${shown
                .map(({ path, text }) => `${path} "${text}"`)
                .join("; ")}${
                earlier.length > shown.length
                  ? "; and older ones, which bookie_search finds"
                  : ""
              }. If this note corrects any of them, save it again with their paths in replaces.`,
            }
          : saved;
        const result = {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(receipt),
            },
          ],
          details: receipt,
        };
        filter.remember(callId, result, scope.assertCurrent, "save");
        return result;
      } catch (error) {
        if (
          error === invalid ||
          error === secret ||
          error === notSaved ||
          (error instanceof Error && isSizeError(error.message))
        )
          throw error;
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
