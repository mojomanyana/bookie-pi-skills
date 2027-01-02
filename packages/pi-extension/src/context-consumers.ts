import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { Type } from "typebox";
import {
  DEFAULT_MAX_BYTES,
  defineTool,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  containsDetectedSecret,
  MAX_CONTEXT_TEXT_BYTES,
  MAX_SELECTED_NOTES,
  prepareContext,
  prepareCanonicalExport,
  revalidateContext,
  type PreparedContextBundle,
  type PrepareContextRequest,
  type ProducerReference,
} from "pi-bookie-core";
import { ProjectMemoryUnavailable } from "./memory-readiness.js";
import {
  checkOnce,
  DISCLOSURE_WITHHELD,
  type createDisclosureAuthority,
  type SharedChecks,
} from "./disclosure-authority.js";
import type { createBookieContextFilter } from "./context-filter.js";
import { SIZE_ERRORS } from "./output-guard.js";
import { readProducerReference, ProducerReadError } from "./producer-bridge.js";
import { readScoutBrief } from "./scout-checkpoint-source.js";

const ENTRY = "bookie-prepared-context-v1",
  EVENT = "bookie:resolve:v1",
  /** What Pi shows of one answer, less some room. */
  MAX_RESULT = DEFAULT_MAX_BYTES - 512,
  /** The session keeps only names and hashes of a packet. More is not from Bookie. */
  MAX_RECORD = 1_048_576;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const textHash = (text: string) =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
// Only match deliberately prepared, in-memory inputs. A prior digest cannot
// recreate disclosure permission or cause a vault scan on a new branch.
function contextKey(bundle: PreparedContextBundle, ids?: readonly string[]) {
  return textHash(
    JSON.stringify([
      "bookie-selected-inputs/v1",
      bundle.scope,
      bundle.controlRevision,
      bundle.binding.destination,
      bundle.source,
      bundle.request.project,
      ids ?? null,
      bundle.inputs.map(
        ({
          uid,
          path,
          sourceHash,
          textHash,
          representation,
          sensitivity,
          truncated,
        }) => [
          uid,
          path,
          sourceHash,
          textHash,
          representation,
          sensitivity,
          truncated,
        ],
      ),
    ]),
  );
}
/** A part of a text. Offsets count bytes, and no character is cut in two. */
function partOf(text: string, offset: number, maximum: number) {
  const bytes = Buffer.from(text);
  const inside = (at: number) =>
    at < bytes.length && (bytes[at]! & 0xc0) === 0x80;
  let from = Math.min(bytes.length, offset);
  while (inside(from)) from--;
  let end = Math.min(bytes.length, from + Math.max(4, maximum));
  while (inside(end)) end--;
  return {
    excerpt: bytes.subarray(from, end).toString("utf8"),
    offset: from,
    nextOffset: end < bytes.length ? end : null,
  };
}
type Status =
  "unavailable" | "missing" | "stale" | "suppressed" | "denied" | "incomplete";
class ConsumerError extends Error {
  constructor(
    readonly status: Status,
    readonly causeUnknown = false,
    message = `Bookie consumer failed: ${status}.`,
  ) {
    super(message);
  }
}
function fail(status: Status, causeUnknown = false): never {
  throw new ConsumerError(status, causeUnknown);
}
function tooLarge(message: string): never {
  throw new ConsumerError("incomplete", false, message);
}
function sourceFailure(reason: string): never {
  return fail(
    reason === "suppressed"
      ? "suppressed"
      : reason === "policy" || reason === "scope" || reason === "authority"
        ? "denied"
        : reason === "stale" ||
            reason === "source-changed" ||
            reason === "conflict"
          ? "stale"
          : "unavailable",
    ![
      "suppressed",
      "policy",
      "scope",
      "authority",
      "stale",
      "source-changed",
      "conflict",
    ].includes(reason),
  );
}
const toFailure = (error: unknown) =>
  error instanceof ConsumerError
    ? error
    : error instanceof ProducerReadError
      ? new ConsumerError(
          error.code === "invalid-range"
            ? "incomplete"
            : error.code === "not-found"
              ? "missing"
              : error.code === "source-changed"
                ? "stale"
                : error.code === "authority"
                  ? "denied"
                  : "unavailable",
          error.code === "unavailable",
        )
      : error instanceof ProjectMemoryUnavailable ||
          (error instanceof Error && error.message === DISCLOSURE_WITHHELD)
        ? new ConsumerError("denied")
        : new ConsumerError("unavailable", true);
type Authority = ReturnType<typeof createDisclosureAuthority>;
type Ticket = Awaited<ReturnType<Authority["capture"]>>;
type ContextReference = {
  kind: "context";
  bundleId: string;
  inputIds?: readonly string[];
  offset?: number;
};
type ProducerReferenceRequest = {
  kind: "producer";
  registrationId: string;
  part: "final" | "partial" | "manifest" | "brief";
  offset?: number;
};
type Reference = ContextReference | ProducerReferenceRequest;
type BodyAuthorization = (scope: {
  record: ProducerReference;
  part: "final" | "partial" | "brief";
  project: Ticket["scope"]["project"];
  destination: Ticket["binding"]["destination"];
}) => Promise<{ sensitivity: string }>;
interface Resolved {
  status: "resolved";
  excerpt: string;
  /** Where this part and the next one begin, in bytes of the whole text. */
  offset: number;
  nextOffset: number | null;
  complete: boolean;
  truncated: boolean;
  references: readonly object[];
  untrusted: true;
}
interface Resolution {
  result: Resolved;
  assertCurrent: (shared?: SharedChecks) => Promise<void>;
}
interface SavedBundle {
  schema: 1;
  bundleId: string;
  root: string;
  vaultUid: string;
  projectUid: string;
  request: PrepareContextRequest;
  controlRevision: string;
  binding: Ticket["binding"];
  inputs: readonly { path: string; uid: string; sourceHash: string }[];
}
function budget(value: unknown): number {
  if (value === undefined) return MAX_CONTEXT_TEXT_BYTES;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    fail("incomplete");
  return Math.min(value, MAX_CONTEXT_TEXT_BYTES);
}
function validReference(value: unknown): value is Reference {
  if (
    !object(value) ||
    (value.offset !== undefined &&
      !(Number.isSafeInteger(value.offset) && Number(value.offset) >= 0))
  )
    return false;
  if (value.kind === "context")
    return (
      typeof value.bundleId === "string" &&
      /^sha256:[a-f0-9]{64}$/.test(value.bundleId) &&
      Object.keys(value).every((key) =>
        ["kind", "bundleId", "inputIds", "offset"].includes(key),
      ) &&
      (value.inputIds === undefined ||
        (Array.isArray(value.inputIds) &&
          value.inputIds.length > 0 &&
          value.inputIds.length <= MAX_SELECTED_NOTES &&
          value.inputIds.every(
            (x) => typeof x === "string" && x.length <= 256,
          )))
    );
  return (
    value.kind === "producer" &&
    typeof value.registrationId === "string" &&
    /^sha256:[a-f0-9]{64}$/.test(value.registrationId) &&
    ["final", "partial", "manifest", "brief"].includes(String(value.part)) &&
    Object.keys(value).every((key) =>
      ["kind", "registrationId", "part", "offset"].includes(key),
    )
  );
}
const inert = (value: object) =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/gu,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
/**
 * One answer holds what Pi shows of it. A longer text goes on at nextOffset. A long list of sources is shortened, with
 * the number of the rest: in the text, every note names itself.
 */
function toolResult(name: string, value: object, field?: "excerpt" | "jsonl") {
  const row: Record<string, unknown> = { ...value };
  const list = field === "jsonl" ? "records" : "references";
  const sources = row[list];
  if (Array.isArray(sources)) {
    let room = field ? MAX_RESULT / 4 : MAX_RESULT - 2_000;
    const shown = (sources as object[]).filter(
      (source) => (room -= Buffer.byteLength(inert(source)) + 1) >= 0,
    );
    if (shown.length < sources.length) {
      row[list] = shown;
      row.leftOut = `${sources.length - shown.length} more notes are not listed here. In the text, each note comes with its id, path and hash.`;
    }
  }
  const whole = field ? String(row[field]) : "";
  const from = Number(row.offset ?? 0);
  let text: string;
  for (let room = Buffer.byteLength(whole); ;) {
    if (field) {
      const { excerpt, nextOffset } = partOf(whole, 0, room);
      row[field] = excerpt;
      if (nextOffset !== null) {
        row.nextOffset = from + nextOffset;
        row.complete = false;
        if (field === "excerpt") row.truncated = true;
      }
      if (typeof row.nextOffset === "number")
        row.nextStep = `The text goes on. Call ${name} again with offset ${row.nextOffset} for the next part.`;
    }
    text = inert(row);
    const size = Buffer.byteLength(text);
    if (size <= MAX_RESULT || room === 0) break;
    room = Math.floor((room * MAX_RESULT * 0.98) / size);
  }
  return {
    content: [{ type: "text" as const, text }],
    details: {
      mode: "bookie-consumer",
      bytes: Buffer.byteLength(text),
      untrusted: true,
    },
  };
}

export function registerContextConsumers(
  pi: ExtensionAPI,
  authority: Authority,
  filter: ReturnType<typeof createBookieContextFilter>,
) {
  const bundles = new Map<string, PreparedContextBundle>();
  let context: ExtensionContext | undefined;
  let epoch = 0;
  const reset = (_event: unknown, ctx: ExtensionContext) => {
    epoch++;
    bundles.clear();
    context = ctx;
  };
  pi.on("session_start", reset);
  pi.on("session_tree", reset);
  pi.on("session_shutdown", () => {
    epoch++;
    bundles.clear();
    context = undefined;
  });
  pi.on("model_select", () => {
    epoch++;
    bundles.clear();
  });
  pi.on("before_agent_start", (_event, ctx) => {
    context = ctx;
  });
  const aborted = (signal?: AbortSignal) => {
    if (signal?.aborted)
      throw new DOMException("Bookie request was aborted.", "AbortError");
  };
  async function ticket(
    ctx: ExtensionContext,
    dependency: "registry" | "canonical",
  ) {
    const root = await authority.selectedRoot(ctx);
    return authority.capture(root, ctx, dependency);
  }
  function saved(ctx: ExtensionContext, id: string): SavedBundle {
    for (const entry of [...ctx.sessionManager.getBranch()].reverse()) {
      if (entry.type !== "custom" || entry.customType !== ENTRY) continue;
      const data: unknown = entry.data;
      if (!object(data) || data.bundleId !== id) continue;
      if (
        Buffer.byteLength(JSON.stringify(data)) > MAX_RECORD ||
        data.schema !== 1 ||
        typeof data.root !== "string" ||
        typeof data.vaultUid !== "string" ||
        typeof data.projectUid !== "string" ||
        !object(data.request) ||
        !object(data.binding) ||
        !Array.isArray(data.inputs) ||
        data.inputs.length > MAX_SELECTED_NOTES
      )
        fail("stale");
      return data as unknown as SavedBundle;
    }
    return fail("missing");
  }
  function selectedSaved(selected: Ticket, record: SavedBundle) {
    if (
      record.root !== selected.root ||
      record.vaultUid !== selected.scope.vaultUid ||
      record.projectUid !== selected.scope.project.uid
    )
      fail("denied");
  }
  function sourceReferences(
    bundle: PreparedContextBundle,
    inputs: PreparedContextBundle["inputs"],
  ) {
    return inputs.map((input) => ({
      kind: "bookie-context-input",
      bundleId: bundle.digest,
      path: input.path,
      uid: input.uid,
      sourceHash: input.sourceHash,
      textHash: input.textHash,
      source: bundle.source,
      representation: input.representation,
      truncated: input.truncated,
    }));
  }
  async function prepare(
    ctx: ExtensionContext,
    params: {
      selectors?: readonly { path: string; sourceHash?: string }[];
      fromBundleId?: string;
      source?: { mode: string; commit?: string };
      maxBytes?: number;
    },
    signal?: AbortSignal,
  ) {
    aborted(signal);
    context = ctx;
    const selected = await ticket(ctx, "canonical"),
      selectedEpoch = epoch;
    if (
      (params.selectors === undefined) ===
      (params.fromBundleId === undefined)
    )
      fail("incomplete");
    if ((params.selectors?.length ?? 0) > MAX_SELECTED_NOTES)
      tooLarge(SIZE_ERRORS.selection(params.selectors!.length));
    let input: PrepareContextRequest;
    if (params.fromBundleId) {
      const previous = saved(ctx, params.fromBundleId);
      selectedSaved(selected, previous);
      input = {
        ...structuredClone(previous.request),
        project: selected.scope.project,
      };
    } else
      input = {
        project: selected.scope.project,
        selectors: params.selectors as PrepareContextRequest["selectors"],
        ...(params.source === undefined
          ? {}
          : {
              source: params.source as NonNullable<
                PrepareContextRequest["source"]
              >,
            }),
        ...(params.maxBytes === undefined
          ? {}
          : {
              maxContentBytes: budget(params.maxBytes),
              maxTotalBytes: budget(params.maxBytes),
            }),
      };
    const result = await prepareContext(selected.root, input, {
      binding: selected.binding,
      ...(signal ? { signal } : {}),
    });
    if (!result.ok) {
      if (result.bytes !== undefined)
        tooLarge(SIZE_ERRORS.packet(result.bytes, input.maxTotalBytes));
      sourceFailure(result.reason);
    }
    if (
      result.bundle.inputs.some(
        (row) => !selected.classes.includes(row.sensitivity),
      )
    )
      fail("denied");
    await selected.assertCurrent();
    if (epoch !== selectedEpoch) fail("denied");
    aborted(signal);
    const bundle = result.bundle,
      record: SavedBundle = {
        schema: 1,
        bundleId: bundle.digest,
        root: selected.root,
        vaultUid: selected.scope.vaultUid,
        projectUid: selected.scope.project.uid,
        request: {
          ...bundle.request,
          selectors: bundle.inputs.map((row) => ({
            path: row.path,
            sourceHash: row.sourceHash,
          })),
        },
        controlRevision: bundle.controlRevision,
        binding: bundle.binding,
        inputs: bundle.inputs.map((row) => ({
          path: row.path,
          uid: row.uid,
          sourceHash: row.sourceHash,
        })),
      };
    if (Buffer.byteLength(JSON.stringify(record)) > MAX_RECORD)
      fail("incomplete");
    pi.appendEntry(ENTRY, record);
    bundles.set(bundle.digest, bundle);
    while (bundles.size > 16) bundles.delete(bundles.keys().next().value!);
    return {
      value: {
        status: "prepared",
        bundleId: bundle.digest,
        source: bundle.source,
        references: sourceReferences(bundle, bundle.inputs),
        untrusted: true,
      },
      assertCurrent: async (shared?: SharedChecks) => {
        await selected.assertCurrent(shared);
        if (epoch !== selectedEpoch) fail("denied");
      },
    };
  }
  async function resolveContext(
    ctx: ExtensionContext,
    reference: ContextReference,
    maximum: number,
    read: boolean,
    signal?: AbortSignal,
  ): Promise<Resolution> {
    const selected = await ticket(ctx, "canonical"),
      selectedEpoch = epoch,
      record = saved(ctx, reference.bundleId);
    selectedSaved(selected, record);
    const bundle = bundles.get(reference.bundleId);
    if (!bundle) fail("stale");
    const check = async (shared?: SharedChecks) => {
      aborted(signal);
      if (epoch !== selectedEpoch) fail("denied");
      saved(ctx, reference.bundleId);
      await selected.assertCurrent(shared);
      await checkOnce(shared, bundle, async () => {
        const result = await revalidateContext(selected.root, bundle, {
          binding: selected.binding,
          ...(signal ? { signal } : {}),
        });
        if (!result.ok) sourceFailure(result.reason);
        if (
          result.bundle.inputs.some(
            (row) => !selected.classes.includes(row.sensitivity),
          )
        )
          fail("denied");
      });
      await selected.assertCurrent(shared);
      aborted(signal);
    };
    await check();
    const ids = reference.inputIds ? new Set(reference.inputIds) : undefined;
    const inputs = bundle.inputs.filter((row) => !ids || ids.has(row.uid));
    if (ids && inputs.length !== ids.size) fail("missing");
    const text = read
      ? inputs
          .map(
            (input) =>
              `[${input.uid} ${input.path} ${input.sourceHash}]\n${input.text}`,
          )
          .join("\n\n")
      : "";
    const part = partOf(text, read ? (reference.offset ?? 0) : 0, maximum),
      truncated =
        part.nextOffset !== null || inputs.some((input) => input.truncated);
    return {
      result: {
        status: "resolved",
        ...part,
        complete: part.offset === 0 && !truncated,
        truncated,
        references: sourceReferences(bundle, inputs),
        untrusted: true,
      },
      assertCurrent: check,
    };
  }
  async function resolveProducer(
    ctx: ExtensionContext,
    reference: ProducerReferenceRequest,
    maximum: number,
    authorizeBody?: BodyAuthorization,
    signal?: AbortSignal,
  ): Promise<Resolution> {
    const selected = await ticket(ctx, "registry"),
      selectedEpoch = epoch,
      row = selected.controls.registrations.find(
        (row) => row.id === reference.registrationId,
      );
    if (!row) fail("missing");
    if (
      row.project.uid !== selected.scope.project.uid ||
      !selected.classes.includes(row.sensitivity)
    )
      fail("denied");
    if (
      selected.controls.controls.some(
        (c) =>
          c.project.uid === row.project.uid &&
          c.target.kind === "producer" &&
          c.target.registrationId === row.id,
      )
    )
      fail("suppressed");
    const checkAuthority = async (shared?: SharedChecks) => {
      aborted(signal);
      if (epoch !== selectedEpoch) fail("denied");
      await selected.assertCurrent(shared);
      if (reference.part !== "manifest") {
        let sensitivity = selected.producerBodyClass(row.record);
        if (authorizeBody) {
          try {
            const result = await authorizeBody({
              record: structuredClone(row.record),
              part: reference.part,
              project: selected.scope.project,
              destination: selected.binding.destination,
            });
            sensitivity = result.sensitivity;
          } catch {
            fail("denied");
          }
        }
        if (!sensitivity || !selected.classes.includes(sensitivity))
          fail("denied");
      }
      await selected.assertCurrent(shared);
      aborted(signal);
    };
    await checkAuthority();
    if (row.record.producer === "pi-scout-research") {
      if (reference.part !== "brief" && reference.part !== "manifest")
        fail("incomplete");
      const source = {
        kind: "bookie-producer",
        registrationId: row.id,
        part: reference.part,
        producer: row.record.producer,
        sourceHash: row.record.reference.sha256,
        bytes: row.record.reference.byteLength,
        historical:
          row.record.owner.sessionId !== ctx.sessionManager.getSessionId(),
        approval: false,
      };
      if (reference.part === "manifest") {
        const part = partOf(
          JSON.stringify(source),
          reference.offset ?? 0,
          maximum,
        );
        return {
          result: {
            status: "resolved",
            ...part,
            complete: part.offset === 0 && part.nextOffset === null,
            truncated: part.nextOffset !== null,
            references: [source],
            untrusted: true,
          },
          assertCurrent: checkAuthority,
        };
      }
      const { assertCurrent, ...body } = await readScoutBrief(
        pi,
        ctx,
        row.record,
        maximum,
        reference.offset ?? 0,
        checkAuthority,
      );
      return {
        result: {
          status: "resolved",
          ...body,
          references: [source],
          untrusted: true,
        },
        assertCurrent: async (shared) => {
          await checkAuthority(shared);
          await checkOnce(shared, row.id, assertCurrent);
        },
      };
    }
    if (row.record.producer !== "pi-daddy" || reference.part === "brief")
      fail("incomplete");
    const reply = await readProducerReference(
      pi,
      ctx,
      row.record,
      checkAuthority,
    );
    await checkAuthority();
    const manifest = reply.manifest as Record<string, unknown>;
    const operation = manifest.operation as Record<string, unknown>;
    const runtime = object(operation.runtime) ? operation.runtime : {};
    const source = {
      kind: "bookie-producer",
      representation:
        reference.part === "manifest"
          ? "bookie-producer-reference/v1"
          : "utf8-producer-text/v1",
      execution: {
        state: operation.state,
        work: ["succeeded", "failed", "unknown"].includes(String(runtime.work))
          ? runtime.work
          : "unknown",
        control: runtime.control === "failed" ? "failed" : "unknown",
      },
      approval: false,
      registrationId: row.id,
      producer: row.record.producer,
      producerInstance: row.record.producerInstance,
      owner: row.record.owner,
      operationId: row.record.operationId,
      executionId: row.record.executionId,
      part: reference.part,
      manifest: {
        sha256: row.record.reference.sha256,
        bytes: row.record.reference.byteLength,
      },
      historical:
        row.record.owner.sessionId !== ctx.sessionManager.getSessionId(),
    };
    let text: string;
    if (reference.part === "manifest")
      text = JSON.stringify({
        reference: source,
        scope: "retained producer metadata; no semantic approval",
      });
    else {
      const part = reply[reference.part];
      if (!object(part) || typeof part.text !== "string") fail("incomplete");
      if (
        Buffer.byteLength(part.text) > 4_194_304 ||
        containsDetectedSecret(part.text)
      )
        fail("denied");
      text = part.text;
    }
    const contentHash = textHash(text),
      part = partOf(text, reference.offset ?? 0, maximum);
    const assertCurrent = async (shared?: SharedChecks) => {
      await checkAuthority(shared);
      const subject = [row.id, reference.part, contentHash].join(" ");
      await checkOnce(shared, subject, async () => {
        const current = await readProducerReference(
          pi,
          ctx,
          row.record,
          checkAuthority,
        );
        if (reference.part !== "manifest") {
          const part = current[reference.part];
          if (
            !object(part) ||
            typeof part.text !== "string" ||
            textHash(part.text) !== contentHash
          )
            fail("stale");
        }
      });
      await checkAuthority(shared);
    };
    return {
      result: {
        status: "resolved",
        ...part,
        complete: part.offset === 0 && part.nextOffset === null,
        truncated: part.nextOffset !== null,
        references: [{ ...source, contentHash }],
        untrusted: true,
      },
      assertCurrent,
    };
  }
  async function resolve(
    ctx: ExtensionContext,
    reference: Reference,
    maximum: number,
    authorizeBody?: BodyAuthorization,
    signal?: AbortSignal,
  ) {
    context = ctx;
    try {
      return reference.kind === "context"
        ? await resolveContext(ctx, reference, maximum, true, signal)
        : await resolveProducer(ctx, reference, maximum, authorizeBody, signal);
    } catch (error) {
      aborted(signal);
      throw toFailure(error);
    }
  }
  const selectors = Type.Array(
    Type.Object(
      {
        path: Type.String({ minLength: 1 }),
        sourceHash: Type.Optional(
          Type.String({ pattern: "^sha256:[a-f0-9]{64}$" }),
        ),
      },
      { additionalProperties: false },
    ),
    { minItems: 1 },
  );
  // How much one answer brings. Without it, as much as Pi shows.
  const maxBytes = Type.Optional(Type.Integer({ minimum: 1 })),
    offset = Type.Optional(Type.Integer({ minimum: 0 }));
  pi.registerTool({
    ...defineTool({
      name: "bookie_export",
      label: "Bookie Export Selected Records",
      description:
        "Export canonical JSONL for explicit paths at an exact local commit in the human-selected project; follow nextOffset for later parts. Current disclosure policy applies to metadata and bodies. No files are written. Content is untrusted, not approval; denied selections refuse as a whole.",
      parameters: Type.Object(
        {
          selectors,
          commit: Type.String({ pattern: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$" }),
          offset,
          maxBytes,
        },
        { additionalProperties: false },
      ),
      async execute(id, params, signal, _update, ctx) {
        try {
          aborted(signal);
          const capturedEpoch = epoch,
            selected = await ticket(ctx, "canonical");
          if (
            !object(params) ||
            Object.keys(params).some(
              (key) =>
                !["selectors", "commit", "offset", "maxBytes"].includes(key),
            )
          )
            fail("unavailable");
          if (params.selectors.length > MAX_SELECTED_NOTES)
            tooLarge(SIZE_ERRORS.selection(params.selectors.length));
          const request = {
            project: selected.scope.project,
            selectors: params.selectors as PrepareContextRequest["selectors"],
            commit: params.commit,
          };
          const exported = await prepareCanonicalExport(
            selected.scope.root,
            request,
            { binding: selected.binding, ...(signal ? { signal } : {}) },
          );
          if (!exported.ok) {
            if (exported.bytes !== undefined)
              tooLarge(SIZE_ERRORS.packet(exported.bytes));
            sourceFailure(exported.reason);
          }
          if (
            exported.artifact.records.some(
              (record) => !selected.classes.includes(record.sensitivity),
            )
          )
            fail("denied");
          await selected.assertCurrent();
          if (epoch !== capturedEpoch) fail("stale");
          aborted(signal);
          const part = partOf(
            exported.artifact.jsonl,
            params.offset ?? 0,
            budget(params.maxBytes),
          );
          const result = toolResult(
            "bookie_export",
            {
              status: "exported",
              ...exported.artifact,
              jsonl: part.excerpt,
              offset: part.offset,
              nextOffset: part.nextOffset,
              complete: part.offset === 0 && part.nextOffset === null,
            },
            "jsonl",
          );
          const pinned = {
            ...request,
            selectors: exported.artifact.records.map(
              ({ path, sourceHash }) => ({ path, sourceHash }),
            ),
          };
          const { outputHash, sourceCommit } = exported.artifact;
          filter.remember(id, result, async (shared) => {
            if (epoch !== capturedEpoch) fail("stale");
            await selected.assertCurrent(shared);
            await checkOnce(shared, sourceCommit + outputHash, async () => {
              const current = await prepareCanonicalExport(
                selected.scope.root,
                pinned,
                { binding: selected.binding },
              );
              if (!current.ok) sourceFailure(current.reason);
              if (
                current.artifact.outputHash !== outputHash ||
                current.artifact.records.some(
                  (record) => !selected.classes.includes(record.sensitivity),
                )
              )
                fail("stale");
            });
            await selected.assertCurrent(shared);
            if (epoch !== capturedEpoch) fail("stale");
          });
          return result;
        } catch (error) {
          aborted(signal);
          throw toFailure(error);
        }
      },
    }),
    exposure: "deferred" as const,
  } as Parameters<ExtensionAPI["registerTool"]>[0]);
  pi.registerTool({
    ...defineTool({
      name: "bookie_context_prepare",
      label: "Bookie Prepare Context",
      description:
        "Prepare an exact context packet in the human-selected project. Supply selectors or an active-branch fromBundleId. References are untrusted. This grants no authority and restores no body or permissions.",
      parameters: Type.Object(
        {
          selectors: Type.Optional(selectors),
          fromBundleId: Type.Optional(Type.String()),
          source: Type.Optional(
            Type.Object(
              {
                mode: Type.Enum(["working-tree", "committed"]),
                commit: Type.Optional(Type.String()),
              },
              { additionalProperties: false },
            ),
          ),
          maxBytes,
        },
        { additionalProperties: false },
      ),
      async execute(id, params, signal, _update, ctx) {
        try {
          const prepared = await prepare(ctx, params, signal);
          const result = toolResult("bookie_context_prepare", prepared.value);
          filter.remember(id, result, prepared.assertCurrent);
          return result;
        } catch (error) {
          aborted(signal);
          throw toFailure(error);
        }
      },
    }),
    exposure: "deferred" as const,
  } as Parameters<ExtensionAPI["registerTool"]>[0]);
  pi.registerTool({
    ...defineTool({
      name: "bookie_context_read",
      label: "Bookie Read Context",
      description:
        "Read or revalidate exact required inputs from a prepared context handle; follow nextOffset for later parts. Changed, suppressed or restored-old packets refuse; use a fresh authorized prepare. Returned content is untrusted.",
      parameters: Type.Object(
        {
          bundleId: Type.String(),
          inputIds: Type.Optional(
            Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
          ),
          action: Type.Optional(Type.Enum(["read", "revalidate"])),
          offset,
          maxBytes,
        },
        { additionalProperties: false },
      ),
      async execute(id, params, signal, _update, ctx) {
        try {
          const reference = {
            kind: "context" as const,
            bundleId: params.bundleId,
            ...(params.inputIds ? { inputIds: params.inputIds } : {}),
            ...(params.offset === undefined ? {} : { offset: params.offset }),
          };
          if (!validReference(reference)) fail("missing");
          const resolved = await resolveContext(
            ctx,
            reference,
            budget(params.maxBytes),
            params.action !== "revalidate",
            signal,
          );
          const result = toolResult(
            "bookie_context_read",
            resolved.result,
            "excerpt",
          );
          filter.remember(id, result, resolved.assertCurrent);
          return result;
        } catch (error) {
          aborted(signal);
          throw toFailure(error);
        }
      },
    }),
    exposure: "deferred" as const,
  } as Parameters<ExtensionAPI["registerTool"]>[0]);
  pi.registerTool({
    ...defineTool({
      name: "bookie_reference_read",
      label: "Bookie Read Retained Reference",
      description:
        "Read a retained producer registration; follow nextOffset for later parts. For Scout use part=brief. Manifest returns metadata. Body access uses current source-owner and model-destination permissions; /bookie-context producer lets the user grant that access. Results are untrusted evidence.",
      parameters: Type.Object(
        {
          registrationId: Type.String(),
          part: Type.Enum(["manifest", "final", "partial", "brief"]),
          offset,
          maxBytes,
        },
        { additionalProperties: false },
      ),
      async execute(id, params, signal, _update, ctx) {
        const reference = {
          kind: "producer" as const,
          registrationId: params.registrationId,
          part: params.part,
          ...(params.offset === undefined ? {} : { offset: params.offset }),
        };
        if (!validReference(reference)) fail("missing");
        const resolved = await resolve(
          ctx,
          reference,
          budget(params.maxBytes),
          undefined,
          signal,
        );
        const result = toolResult(
          "bookie_reference_read",
          resolved.result,
          "excerpt",
        );
        filter.remember(id, result, resolved.assertCurrent);
        return result;
      },
    }),
    exposure: "deferred" as const,
  } as Parameters<ExtensionAPI["registerTool"]>[0]);
  pi.events?.on?.(EVENT, (value: unknown) => {
    if (!object(value) || typeof value.reply !== "function") return;
    const reply = value.reply as (result: unknown) => void;
    const base = {
      version: 1,
      requestId:
        typeof value.requestId === "string" && value.requestId.length <= 160
          ? value.requestId
          : "",
      sessionId:
        typeof value.sessionId === "string" && value.sessionId.length <= 256
          ? value.sessionId
          : "",
      cwd:
        typeof value.cwd === "string" && value.cwd.length <= 4096
          ? value.cwd
          : "",
    };
    void (async () => {
      const ctx = context;
      if (
        !ctx ||
        value.version !== 1 ||
        typeof value.requestId !== "string" ||
        value.requestId.length > 160 ||
        value.sessionId !== ctx.sessionManager.getSessionId() ||
        value.cwd !== (await realpath(ctx.cwd)) ||
        !validReference(value.reference)
      )
        fail("denied");
      let reference = value.reference;
      let key: string | undefined;
      if (reference.kind === "context" && value.pinContext === true) {
        const { inputIds } = reference;
        const match =
          value.contextKey === undefined
            ? bundles.get(reference.bundleId)
            : [...bundles.values()]
                .reverse()
                .find((b) => contextKey(b, inputIds) === value.contextKey);
        if (!match) fail("stale");
        key = contextKey(match, inputIds);
        reference = { ...reference, bundleId: match.digest };
      } else if (value.contextKey !== undefined) fail("denied");
      const resolved = await resolve(
        ctx,
        reference,
        budget(value.maxBytes),
        typeof value.authorizeBody === "function"
          ? (value.authorizeBody as BodyAuthorization)
          : undefined,
      );
      reply({
        ...base,
        ok: true,
        result: resolved.result,
        ...(key ? { contextKey: key } : {}),
        assertCurrent: resolved.assertCurrent,
      });
    })().catch((error) => {
      const failure = toFailure(error);
      try {
        reply({
          ...base,
          ok: false,
          status: failure.status,
          ...(failure.causeUnknown ? { causeUnknown: true } : {}),
        });
      } catch {
        /* A disconnected consumer cannot mutate data or redispatch. */
      }
    });
  });
  // Reuse the ordinary body reader and its current destination policy. The
  // checkpoint records availability only; its note never copies the excerpt.
  return async function checkCheckpointSource(
    ctx: ExtensionContext,
    registrationId: string,
    part: "final" | "brief",
    signal?: AbortSignal,
  ) {
    try {
      const checked = await resolve(
        ctx,
        { kind: "producer", registrationId, part },
        16,
        undefined,
        signal,
      );
      await checked.assertCurrent();
      return true;
    } catch {
      aborted(signal);
      return false;
    }
  };
}
