import { createHash } from "node:crypto";
import { posix } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  inspectConcept,
  loadConcept,
  containsDetectedSecret,
} from "pi-bookie-core";
import { activitySections, validOpenChoice } from "./open-choice.js";
import type { createManagedMemory } from "./managed-memory.js";
import type { createDisclosureAuthority } from "./disclosure-authority.js";
import type { createCaptureAuthority } from "./capture-authority.js";
import { loadEcosystemConfig } from "./ecosystem-config.js";

type Disclosure = ReturnType<typeof createDisclosureAuthority>;
type Ticket = Awaited<ReturnType<Disclosure["capture"]>>;
type Ref = { note: string; stamp: string; choice: boolean };
type Sink = (scope: string, ref: Ref, predecessor?: Ref) => unknown;
const hash = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
const unavailable = () =>
  Error("Follow-up unavailable. Recheck the current Bookie decision.");
const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const hex = /^[a-f0-9]{32}$/u;
const states = [
  "ready",
  "decision",
  "waiting",
  "replan",
  "paused",
  "working",
  "check",
  "uncertain",
  "verified",
  "cancelled",
  "replaced",
];
export const workScope = (root: string, project: string) =>
  hash(["bookie-director-project-v1", root, project]);
// Daddy stamps the environment for descendants after this owner starts.
// Use Director's root lease, which captured launch depth before that change.
function observing(pi: ExtensionAPI, ctx: ExtensionContext) {
  let yes = false;
  pi.events?.emit?.("principal:work-root:v1", {
    version: 1,
    ctx,
    allow() {
      yes = true;
    },
  });
  return yes;
}
const enabled = (pi: ExtensionAPI, ctx: ExtensionContext) =>
  ctx.mode === "tui" &&
  ctx.hasUI &&
  ctx.isProjectTrusted?.() === true &&
  !ctx.signal?.aborted &&
  !process.env.PRINCIPAL_SESSION_PRIVATE &&
  !process.env.PRINCIPAL_DIRECTOR_OFF &&
  !process.env.PRINCIPAL_TODAY_OFF &&
  !process.env.PI_DADDY_EXECUTION_ID &&
  !process.env.PI_DADDY_CHILD &&
  !process.env.PI_SCOUT_WORKER &&
  observing(pi, ctx);
// Only Bookie dereferences project text. The reference is deterministic within
// this vault, and the control store only receives the key, fingerprint and gate.
async function read(ticket: Ticket, note: string) {
  if (!ticket.managedWorkspace || typeof note !== "string" || !hex.test(note))
    throw unavailable();
  const path = posix.join(
    posix.dirname(ticket.scope.project.path),
    "activities",
    "note-" + note + ".md",
  );
  const item = await inspectConcept(
    ticket.root,
    { path },
    { maxContentBytes: 32000 },
  );
  if (
    !item.ok ||
    item.type !== "Activity" ||
    item.sourceTruncated ||
    item.handling !== "ordinary" ||
    !ticket.allows(item) ||
    item.uid !== "ACT-0" + note.slice(0, 25).toUpperCase() ||
    item.source.path !== path
  )
    throw unavailable();
  const loaded = loadConcept(Buffer.from(item.sourceText), { file: path });
  if (!loaded.ok) throw unavailable();
  const fields = loaded.concept.frontmatter,
    bookie = fields.bookie;
  if (
    !object(bookie) ||
    bookie.project !== ticket.scope.project.path ||
    fields.status !== "stable"
  )
    throw unavailable();
  const sections = activitySections(loaded.concept.bodyText);
  const title = fields.title,
    nextAction = sections?.["Next action"];
  if (
    !validOpenChoice(nextAction) ||
    typeof title !== "string" ||
    title.length > 240 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title) ||
    containsDetectedSecret(title)
  )
    throw unavailable();
  const validation = sections?.Validation;
  const lines =
    validation === "No additional information recorded."
      ? []
      : (validation?.split("\n") ?? []);
  const after = /^Prerequisite (w-[a-f0-9]{32})$/u.exec(lines[0] ?? "")?.[1];
  if (after) lines.shift();
  const doneWhen = /^Required check\. (.+)$/u.exec(lines[0] ?? "")?.[1];
  if (doneWhen && validOpenChoice(doneWhen)) lines.shift();
  if (lines.length) throw unavailable();
  const question = sections?.["Unresolved work"];
  const ref = {
    note,
    choice: validOpenChoice(question),
    stamp: hash([item.source.sourceHash, item.uid]),
  };
  await ticket.assertCurrent();
  return {
    ref,
    path,
    title,
    nextAction,
    doneWhen,
    after,
    question: ref.choice ? question : undefined,
  };
}

export async function notifyWork(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  ticket: Ticket,
  path: string,
  action: string,
  guard: () => Promise<void>,
  doneWhen?: string,
  after?: string,
) {
  try {
    if (
      !enabled(pi, ctx) ||
      !ticket.managedWorkspace ||
      loadEcosystemConfig().bookie?.autoRecall === false
    )
      return;
    const sinks: Sink[] = [];
    pi.events?.emit?.("principal:work-consumer:v1", {
      version: 1,
      cwd: ctx.cwd,
      sessionId: ctx.sessionManager.getSessionId(),
      accept(s: Sink) {
        if (typeof s === "function") sinks.push(s);
      },
    });
    if (sinks.length !== 1) return;
    const key = /\/note-([a-f0-9]{32})\.md$/u.exec(path)?.[1];
    if (!key) return;
    const checked = await read(ticket, key);
    if (
      checked.path !== path ||
      checked.nextAction !== action ||
      checked.doneWhen !== doneWhen ||
      checked.after !== after
    )
      return;
    const prior = after ? await read(ticket, after.slice(2)) : undefined;
    await guard();
    if (!enabled(pi, ctx)) return;
    const receipt = sinks[0]?.(
      workScope(ticket.root, ticket.scope.project.uid),
      Object.freeze(checked.ref),
      prior ? Object.freeze(prior.ref) : undefined,
    );
    if (
      object(receipt) &&
      receipt.id === "w-" + key &&
      typeof receipt.state === "string" &&
      states.includes(receipt.state) &&
      typeof receipt.version === "number" &&
      Number.isSafeInteger(receipt.version) &&
      receipt.version > 0
    )
      return {
        id: receipt.id as string,
        version: receipt.version,
        state: receipt.state,
      };
  } catch {
    /* A failed optional handoff cannot change the result of a confirmed Bookie save. */
  }
}

type Evidence = { operation: string; stamp: string };
const digest = /^[a-f0-9]{64}$/u;
// A private locator is useful on a later turn, but it can never authorize a
// body read. Ordinary registry and destination checks still apply to that tool.
export function registeredWorkResult(
  ticket: Ticket,
  cwd: string,
  evidence: Evidence,
) {
  if (!digest.test(evidence.operation) || !digest.test(evidence.stamp)) return;
  const matches = ticket.controls.registrations.filter(
    ({ project, record }) => {
      const { producer, owner, operationId, executionId, kind, reference } =
        record;
      return (
        project.uid === ticket.scope.project.uid &&
        owner.cwd === cwd &&
        producer === "pi-daddy" &&
        kind === "operation-result" &&
        operationId === evidence.operation &&
        hash([
          "principal-result-v1",
          operationId,
          owner.sessionId,
          executionId,
          reference.sha256,
        ]) === evidence.stamp
      );
    },
  );
  const row = matches.length === 1 ? matches[0] : undefined;
  if (
    !row ||
    !/^sha256:[a-f0-9]{64}$/u.test(row.id) ||
    !ticket.classes.includes(row.sensitivity)
  )
    return;
  if (
    ticket.controls.controls.some(
      (c) =>
        c.project.uid === row.project.uid &&
        c.target.kind === "producer" &&
        c.target.registrationId === row.id,
    )
  )
    return;
  const classification = ticket.producerBodyClass(row.record);
  const part =
    classification && ticket.classes.includes(classification)
      ? "final"
      : "manifest";
  return { registrationId: row.id, part };
}

export function registerFollowUp(
  pi: ExtensionAPI,
  managed: ReturnType<typeof createManagedMemory>,
  capture: ReturnType<typeof createCaptureAuthority>,
  disclosure: Disclosure,
  offerReferenceReader: () => void,
  waitForPendingSync: (
    ctx: ExtensionContext,
    signal?: AbortSignal,
  ) => Promise<boolean>,
) {
  let epoch = 0;
  const invalidate = () => {
    epoch++;
  };
  pi.on("session_start", invalidate);
  pi.on("session_shutdown", invalidate);
  pi.on("session_tree", invalidate);
  pi.on("model_select", invalidate);
  pi.events?.on?.("principal:private-stop:v1", invalidate);
  async function open(ctx: ExtensionContext) {
    const start = epoch,
      sid = ctx.sessionManager.getSessionId(),
      cwd = ctx.cwd;
    const allowed = () => {
      if (
        start !== epoch ||
        !enabled(pi, ctx) ||
        !sid ||
        ctx.sessionManager.getSessionId() !== sid ||
        ctx.cwd !== cwd ||
        !capture.canManage() ||
        !disclosure.canManage() ||
        !managed.isAutoEnabled(ctx) ||
        loadEcosystemConfig().bookie?.autoRecall === false
      )
        throw unavailable();
    };
    allowed();
    const selected = await managed.get(ctx);
    if (!selected) throw unavailable();
    const ticket = await disclosure.capture(
      selected.vault.root,
      ctx,
      "canonical",
    );
    if (!ticket.managedWorkspace) throw unavailable();
    const check = async () => {
      allowed();
      await ticket.assertCurrent();
      await selected.vault.assertCurrent();
      allowed();
    };
    await check();
    // An authorized Director scope can offer a result reference on this very
    // turn. Declare its reader before the first request, never a body grant.
    // Explicitly deferred tools, headless or child sessions remain unchanged.
    offerReferenceReader();
    return Object.freeze({
      scope: workScope(ticket.root, ticket.scope.project.uid),
      check,
      async settle(signal?: AbortSignal) {
        allowed();
        const ready = await waitForPendingSync(ctx, signal);
        allowed();
        return ready;
      },
      async resolve(ref: Ref, evidence?: Evidence) {
        allowed();
        const result = await read(ticket, ref.note);
        if (result.ref.stamp !== ref.stamp || result.ref.choice !== ref.choice)
          throw unavailable();
        let report;
        if (evidence) {
          const catalog = await disclosure.capture(
            ticket.root,
            ctx,
            "registry",
          );
          if (
            !catalog.managedWorkspace ||
            catalog.scope.project.uid !== ticket.scope.project.uid
          )
            throw unavailable();
          report = registeredWorkResult(catalog, cwd, evidence);
          await catalog.assertCurrent();
        }
        await check();
        if (report) offerReferenceReader();
        return {
          ...(report ? { report } : {}),
          path: result.path,
          title: result.title,
          nextAction: result.nextAction,
          ...(result.question ? { question: result.question } : {}),
          ...(result.doneWhen ? { doneWhen: result.doneWhen } : {}),
        };
      },
    });
  }
  pi.events?.on?.("principal:bookie-work:v1", (request: unknown) => {
    if (
      !object(request) ||
      request.version !== 1 ||
      !object(request.ctx) ||
      typeof request.reply !== "function"
    )
      return;
    request.reply(
      open(request.ctx as unknown as ExtensionContext).catch(() => undefined),
    );
  });
}
