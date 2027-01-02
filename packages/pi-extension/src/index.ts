import { registerFollowUp } from "./follow-up.js";
import { registerSubprojectRecall } from "./subproject-recall.js";
import { createManagedMemory } from "./managed-memory.js";
import { registerAutoRecall } from "./auto-recall.js";
import { registerAutoDistill } from "./auto-distill.js";
import { registerReattachCommand } from "./reattach.js";
import { rememberTool } from "./remember.js";
import { registerToolActivation } from "./tool-activation.js";
import { proposeMemoryTool } from "./memory-proposals.js";
import { registerTaskHistory } from "./task-history.js";
import { beginningOf, wrapUntrustedSource } from "./untrusted-text.js";
import { createBookieContextFilter, filterSummary } from "./context-filter.js";
import { registerContextConsumers } from "./context-consumers.js";
import { registerProducerBridge } from "./producer-bridge.js";
import { createDisclosureAuthority } from "./disclosure-authority.js";
import { directorHere } from "./director-here.js";
import { SEARCH_PAGE } from "./managed-recall.js";
import {
  checkpointPreparationFailureMessage,
  guardBookieTool,
  isSizeError,
  MAX_REQUEST_BYTES,
  retainToolPayload,
  SIZE_ERRORS,
  writeFailureMessage,
} from "./output-guard.js";
import {
  createCaptureAuthority,
  type VaultAuthority,
} from "./capture-authority.js";
import {
  amendConceptWithPolicy,
  containsDetectedSecret,
  createCheckpointWithPolicy,
  createConceptWithPolicy,
  DEFAULT_MAX_CONCEPT_BYTES,
  inspectConcept,
  prepareCheckpoint,
  searchVault,
  validateVault,
  type AmendConceptRequest,
  type CheckpointPreview,
  type CreateConceptRequest,
  type FilesystemSearchFilters,
  type PreparedCheckpointPublication,
} from "pi-bookie-core";
import { Type } from "typebox";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  defineTool,
  formatSize,
  truncateHead,
  withFileMutationQueue,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { resolve } from "node:path";

const NOTICE_ALLOWANCE_BYTES = 512;
/** What Pi shows of one answer, less the room for a notice. */
const MAX_ANSWER_BYTES = DEFAULT_MAX_BYTES - NOTICE_ALLOWANCE_BYTES;

interface BookieToolDetails {
  readonly mode: "filesystem";
  readonly complete: boolean;
  readonly outputTruncated: boolean;
  readonly outputBytes: number;
  readonly totalBytes: number;
}

function vaultRoot(value: string | undefined, cwd: string): string {
  if (value === undefined)
    throw new TypeError("Bookie selected vault is required");
  const normalized = value.startsWith("@") ? value.slice(1) : value;
  if (normalized.length === 0) throw new TypeError("vault must not be empty");
  return resolve(cwd, normalized);
}

function inertJson(value: object, spaces?: number): string {
  return JSON.stringify(value, null, spaces).replace(
    /[\u007f-\u009f\u2028\u2029]/gu,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** As much of a long note as one answer can hold, up to the end of a line, and where the next part begins. */
function partOfNote(note: object, text: string): string {
  const from =
    "contentOffset" in note && typeof note.contentOffset === "number"
      ? note.contentOffset
      : 0;
  for (let end = text.length; ;) {
    const sourceText = text.slice(0, end);
    const returnedByteLength = Buffer.byteLength(sourceText);
    const nextOffset = from + returnedByteLength;
    const answer = inertJson({
      tool: "bookie_read",
      result: {
        ...note,
        sourceText,
        returnedByteLength,
        sourceTruncated: true,
        nextOffset,
        nextStep: `The note goes on. Call bookie_read again with offset ${nextOffset} for the next part.`,
      },
    });
    const size = Buffer.byteLength(answer);
    if (size <= MAX_ANSWER_BYTES || end === 0) return answer;
    end = Math.floor((end * MAX_ANSWER_BYTES * 0.98) / size);
    const line = text.lastIndexOf("\n", end - 1) + 1;
    if (line > end / 2) end = line;
    // Never between the two halves of one character.
    else if (/[\ud800-\udbff]/u.test(text.charAt(end - 1))) end--;
  }
}

function serializedToolResult(
  tool:
    | "bookie_read"
    | "bookie_search"
    | "bookie_validate"
    | "bookie_write"
    | "bookie_checkpoint",
  result: object,
): string {
  const compact = inertJson({ tool, result });
  if (Buffer.byteLength(compact, "utf8") <= MAX_ANSWER_BYTES) return compact;
  return tool === "bookie_read" &&
    "sourceText" in result &&
    typeof result.sourceText === "string"
    ? partOfNote(result, result.sourceText)
    : inertJson({ tool, result }, 2);
}

function boundedResult(
  tool:
    | "bookie_read"
    | "bookie_search"
    | "bookie_validate"
    | "bookie_write"
    | "bookie_checkpoint",
  result: object,
  mode: "filesystem",
  complete: boolean,
) {
  const serialized = serializedToolResult(tool, result);
  const truncation = truncateHead(serialized, {
    maxBytes: MAX_ANSWER_BYTES,
    maxLines: DEFAULT_MAX_LINES - 1,
  });
  const notice = truncation.truncated
    ? `\n[Bookie output truncated: showing ${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}. Narrow the query or read a more specific concept.]`
    : "";
  const text = `${truncation.content}${notice}`;
  const details: BookieToolDetails = {
    mode,
    complete,
    outputTruncated: truncation.truncated,
    outputBytes: Buffer.byteLength(text, "utf8"),
    totalBytes: truncation.totalBytes,
  };
  return retainToolPayload(
    { content: [{ type: "text" as const, text }], details },
    result,
  );
}

interface WriteRequestSnapshot {
  readonly request: unknown;
  readonly sourceHash: `sha256:${string}`;
}

function checkRequestCancellation(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new DOMException("Bookie request was aborted.", "AbortError");
  }
}

async function confirmRequest(
  title: string,
  message: string,
  signal: AbortSignal | undefined,
  ctx: ExtensionContext,
): Promise<boolean> {
  checkRequestCancellation(signal);
  try {
    return await ctx.ui.confirm(
      title,
      message,
      signal === undefined ? undefined : { signal },
    );
  } finally {
    // Cancellation takes precedence even when the host dialog rejects with its reason.
    checkRequestCancellation(signal);
  }
}

async function readWriteRequest(
  path: string,
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<WriteRequestSnapshot> {
  checkRequestCancellation(signal);
  const posixFlags =
    constants.O_NOFOLLOW !== undefined && constants.O_NONBLOCK !== undefined;
  if (!posixFlags && process.platform !== "win32") {
    throw new Error("Bookie write request file is invalid.");
  }
  const absolutePath = vaultRoot(path, cwd);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let preLstat: BigIntStats | undefined;
  let preRealPath: string | undefined;
  try {
    if (posixFlags) {
      handle = await open(
        absolutePath,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } else {
      preLstat = await lstat(absolutePath, { bigint: true });
      if (
        preLstat.isSymbolicLink() ||
        !preLstat.isFile() ||
        preLstat.nlink !== 1n
      ) {
        throw new Error("unsafe request file");
      }
      preRealPath = await realpath(absolutePath);
      handle = await open(absolutePath, constants.O_RDONLY);
    }
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      (preLstat !== undefined &&
        (before.dev !== preLstat.dev || before.ino !== preLstat.ino))
    ) {
      throw new Error("unsafe request file");
    }
    if (before.size > BigInt(MAX_REQUEST_BYTES))
      throw new Error(SIZE_ERRORS.request(Number(before.size)));
    const storage = Buffer.allocUnsafe(Number(before.size) + 1);
    let offset = 0;
    while (offset < storage.byteLength) {
      checkRequestCancellation(signal);
      const { bytesRead } = await handle.read(
        storage,
        offset,
        storage.byteLength - offset,
        offset,
      );
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const bytes = storage.subarray(0, offset);
    checkRequestCancellation(signal);
    const after = await handle.stat({ bigint: true });
    checkRequestCancellation(signal);
    if (
      !after.isFile() ||
      after.nlink !== 1n ||
      before.mode !== after.mode ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      BigInt(bytes.byteLength) !== before.size
    ) {
      throw new Error("changed request file");
    }
    if (preLstat !== undefined && preRealPath !== undefined) {
      const postLstat = await lstat(absolutePath, { bigint: true });
      if (
        postLstat.isSymbolicLink() ||
        !postLstat.isFile() ||
        postLstat.nlink !== 1n ||
        postLstat.dev !== preLstat.dev ||
        postLstat.ino !== preLstat.ino ||
        postLstat.size !== preLstat.size ||
        postLstat.mtimeNs !== preLstat.mtimeNs ||
        postLstat.ctimeNs !== preLstat.ctimeNs ||
        (await realpath(absolutePath)) !== preRealPath
      ) {
        throw new Error("changed request file");
      }
    }
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return {
      request: JSON.parse(source) as unknown,
      sourceHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    };
  } catch (error) {
    checkRequestCancellation(signal);
    if (error instanceof Error && isSizeError(error.message)) throw error;
    // eslint-disable-next-line preserve-caught-error -- The cause can name private files.
    throw new Error("Bookie write request file is invalid.");
  } finally {
    await handle?.close().catch(() => {
      checkRequestCancellation(signal);
      throw new Error("Bookie write request file is invalid.");
    });
    checkRequestCancellation(signal);
  }
}

async function requireWriteApproval(
  action: "create" | "amend",
  sourceHash: `sha256:${string}`,
  vault: VaultAuthority,
  requestPath: string,
  request: unknown,
  signal: AbortSignal | undefined,
  ctx: ExtensionContext,
): Promise<void> {
  checkRequestCancellation(signal);
  if (!ctx.hasUI)
    throw new Error(
      "Bookie write requires trusted approval in non-interactive mode.",
    );
  await vault.assertCurrent();
  const target =
    request !== null &&
    typeof request === "object" &&
    "path" in request &&
    typeof request.path === "string"
      ? request.path
      : "<invalid>";
  if (target.length > 4096 || containsDetectedSecret(target))
    throw new Error("Bookie write request file is invalid.");
  const approved = await confirmRequest(
    `Approve Bookie ${action}?`,
    `${inertJson({ vault: vault.root, target, requestPath, sourceHash })}\nThis operation modifies the canonical vault without committing or pushing.`,
    signal,
    ctx,
  );
  if (!approved) throw new Error("Bookie write was not approved.");
  await vault.assertCurrent();
}

type CaptureAuthority = ReturnType<typeof createCaptureAuthority>;

interface PendingCheckpoint {
  readonly vault: VaultAuthority;
  readonly input: Parameters<typeof prepareCheckpoint>[1];
  readonly publication: PreparedCheckpointPublication;
  readonly preview: CheckpointPreview;
  readonly approvalHash: `sha256:${string}`;
  readonly targetPath: string;
  readonly requestPath: string;
}

function checkpointConfirmationMessage(pending: PendingCheckpoint): string {
  const bookie = pending.input.frontmatter.bookie as Readonly<
    Record<string, unknown>
  >;
  return beginningOf(
    `${inertJson({
      vault: pending.vault.root,
      project: bookie.project,
      targetPath: pending.targetPath,
      approvalHash: pending.approvalHash,
    })}\n--- checkpoint preview (untrusted) ---\n${wrapUntrustedSource(pending.preview.bodyText)}`,
    ` They come from ${inertJson({ requestPath: pending.requestPath })}.`,
  );
}

async function publishCheckpoint(
  pending: PendingCheckpoint,
  signal: AbortSignal | undefined,
  assertAuthority: () => Promise<void>,
) {
  const result = await createCheckpointWithPolicy(pending.publication, {
    assertAuthority,
    ...(signal === undefined ? {} : { signal }),
    runExclusive: <T>(absoluteTargetPath: string, mutation: () => Promise<T>) =>
      withFileMutationQueue(absoluteTargetPath, async () => {
        await assertAuthority();
        return mutation();
      }),
  });
  if (!result.ok) {
    if (result.changedPaths.length > 0) {
      throw new Error(
        "Bookie checkpoint may have changed canonical files; reread and validate before retrying.",
      );
    }
    const codes = [...new Set(result.diagnostics.map(({ code }) => code))]
      .sort()
      .join(",");
    throw new Error(`Bookie checkpoint failed: ${codes || "MUTATION-INPUT"}.`);
  }
  return result;
}

interface CheckpointStaging {
  reserve(): boolean;
  commit(pending: PendingCheckpoint): boolean;
  release(): void;
}

function createCheckpointTool(
  staging: CheckpointStaging,
  authority: CaptureAuthority,
) {
  return defineTool({
    name: "bookie_checkpoint",
    label: "Bookie Checkpoint",
    description:
      "Prepare an untrusted checkpoint preview for local trusted UI and create one Activity after approval or stage it for pre-compaction approval. Model output contains bounded status only; validation and saving permission remain separate.",
    parameters: Type.Object(
      {
        vault: Type.Optional(
          Type.String({
            minLength: 1,
            description: "Omit to use the session’s selected Bookie project.",
          }),
        ),
        requestPath: Type.String({ minLength: 1 }),
        timing: Type.Enum(["now", "before-compaction"]),
      },
      { additionalProperties: false },
    ),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if ("approval" in params)
        throw new Error(
          "Bookie approval must come from trusted host authority, not tool arguments.",
        );
      if (params.timing === "now" && !ctx.hasUI && !authority.hasStanding())
        throw new Error(
          "Bookie checkpoint requires trusted approval in non-interactive mode.",
        );
      if (!staging.reserve()) {
        throw new Error("Bookie checkpoint is already staged.");
      }
      let reserved = true;
      try {
        const snapshot = await readWriteRequest(
          params.requestPath,
          ctx.cwd,
          signal,
        );
        const vault = await authority.bind(
          vaultRoot(params.vault, ctx.cwd),
          ctx,
        );
        const root = vault.root;
        const prepared = await prepareCheckpoint(
          root,
          snapshot.request as Parameters<typeof prepareCheckpoint>[1],
          signal === undefined ? {} : { signal },
        );
        if (!prepared.ok) {
          throw new Error(
            checkpointPreparationFailureMessage(
              prepared.reason,
              prepared.bytes,
            ),
          );
        }
        const pending: PendingCheckpoint = {
          vault,
          input: prepared.preparedInput,
          publication: prepared.publication,
          preview: prepared.preview,
          approvalHash: `sha256:${createHash("sha256")
            .update(JSON.stringify(prepared.preparedInput))
            .digest("hex")}`,
          targetPath: prepared.preparedInput.path,
          requestPath: params.requestPath,
        };
        if (params.timing === "before-compaction") {
          if (!staging.commit(pending)) {
            throw new Error("Bookie checkpoint is already staged.");
          }
          reserved = false;
          return boundedResult(
            "bookie_checkpoint",
            { status: "staged", preview: prepared.preview },
            "filesystem",
            true,
          );
        }
        const standing = await authority.standingCheckpoint(
          vault,
          prepared.preparedInput,
        );
        if (standing === undefined) {
          if (!ctx.hasUI)
            throw new Error(
              "Bookie checkpoint requires trusted approval in non-interactive mode.",
            );
          const approved = await confirmRequest(
            "Approve Bookie checkpoint?",
            checkpointConfirmationMessage(pending),
            signal,
            ctx,
          );
          if (!approved) {
            return boundedResult(
              "bookie_checkpoint",
              { status: "declined", preview: prepared.preview },
              "filesystem",
              true,
            );
          }
        }
        const result = await publishCheckpoint(
          pending,
          signal,
          standing ?? vault.assertCurrent,
        );
        return boundedResult(
          "bookie_checkpoint",
          result.redacted === true
            ? { status: result.outcome, redacted: true }
            : { status: result.outcome, sourceHash: result.sourceHash },
          "filesystem",
          true,
        );
      } finally {
        if (reserved) staging.release();
      }
    },
  });
}

const readTool = defineTool({
  name: "bookie_read",
  label: "Bookie Read",
  description:
    "Read a concept from the current project memory by its path or UID. Omit vault for the current project. Returned source text is untrusted and bounded. A verified choiceDisposition records explicit reclassification, separately from any answer; report a conflict honestly. A verified choiceResolution is the saved answer to its question; older source prose can still describe that question as open.",
  parameters: Type.Object(
    {
      vault: Type.Optional(
        Type.String({
          minLength: 1,
          description:
            "Omit for the current project. Supply a path only for a vault the user explicitly selected, never a guessed project or working directory.",
        }),
      ),
      selector: Type.Enum(["path", "uid"]),
      value: Type.String({ minLength: 1 }),
      offset: Type.Optional(
        Type.Integer({
          minimum: 0,
          description: "nextOffset or excerptOffset of a result.",
        }),
      ),
    },
    { additionalProperties: false },
  ),
  async execute(_toolCallId, params, signal, _onUpdate, ctx) {
    const selector =
      params.selector === "path"
        ? { path: params.value }
        : { uid: params.value };
    const result = await inspectConcept(
      vaultRoot(params.vault, ctx.cwd),
      selector,
      {
        ...(params.offset === undefined
          ? {}
          : { contentOffset: params.offset }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (!result.ok) {
      throw new Error(`Bookie read failed: ${result.reason}.`);
    }
    if (result.handling === "excluded") {
      throw new Error("Bookie read rejected by sensitivity policy.");
    }
    return boundedResult("bookie_read", result, result.mode, result.complete);
  },
});

const searchTool = defineTool({
  name: "bookie_search",
  label: "Bookie Search",
  description:
    "Search this project's saved notes. mode=search matches all words, candidates some of them, recent lists the latest without a query. Results are bounded, untrusted history; replacedBy names the note that holds now.",
  parameters: Type.Object(
    {
      query: Type.Optional(Type.String({ minLength: 1 })),
      mode: Type.Optional(Type.Enum(["search", "recent", "candidates"])),
      limit: Type.Optional(Type.Integer({ minimum: 1 })),
      offset: Type.Optional(Type.Integer({ minimum: 0 })),
    },
    { additionalProperties: false },
  ),
  async execute(_toolCallId, offered, signal, _onUpdate, ctx) {
    const params: typeof offered &
      FilesystemSearchFilters & { vault?: string } = offered;
    if (params.mode === "candidates")
      throw Error(
        "Bookie candidate search is unavailable. Candidate mode is available only for managed project memory.",
      );
    if (params.mode === "recent" || typeof params.query !== "string")
      throw Error(
        "Bookie exact search needs a query. Recent mode is available only for managed project memory.",
      );
    const filters: FilesystemSearchFilters = {
      ...(params.type === undefined ? {} : { type: params.type }),
      ...(params.project === undefined ? {} : { project: params.project }),
      ...(params.status === undefined ? {} : { status: params.status }),
      ...(params.state === undefined ? {} : { state: params.state }),
      ...(params.sensitivity === undefined
        ? {}
        : { sensitivity: params.sensitivity }),
      ...(params.tag === undefined ? {} : { tag: params.tag }),
    };
    const result = await searchVault(
      vaultRoot(params.vault, ctx.cwd),
      { query: params.query, filters },
      {
        maxResults: Math.min(
          params.limit ?? SEARCH_PAGE.results,
          SEARCH_PAGE.results,
        ),
        maxExcerptBytes: SEARCH_PAGE.maxExcerptBytes,
        maxTotalTextBytes: SEARCH_PAGE.maxTotalTextBytes,
        ...(params.offset === undefined ? {} : { offset: params.offset }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (!result.complete) {
      throw new Error("Bookie search could not complete safely.");
    }
    return boundedResult("bookie_search", result, result.mode, result.complete);
  },
});

function createWriteTool(authority: CaptureAuthority) {
  return defineTool({
    name: "bookie_write",
    label: "Bookie Write",
    description:
      "Create or amend one canonical Bookie concept from a bounded JSON request file. Requires explicit approval, policy validation, and queued mutation; output is bounded to Pi's 50KB/2000-line limits.",
    parameters: Type.Object(
      {
        vault: Type.Optional(
          Type.String({
            minLength: 1,
            description: "Omit to use the session’s selected Bookie project.",
          }),
        ),
        action: Type.Enum(["create", "amend"]),
        requestPath: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if ("approval" in params)
        throw new Error(
          "Bookie approval must come from trusted host authority, not tool arguments.",
        );
      if (!ctx.hasUI)
        throw new Error(
          "Bookie write requires trusted approval in non-interactive mode.",
        );
      const snapshot = await readWriteRequest(
        params.requestPath,
        ctx.cwd,
        signal,
      );
      const { bodyText } = (snapshot.request ?? {}) as { bodyText?: unknown };
      const bytes =
        typeof bodyText === "string" ? Buffer.byteLength(bodyText) : 0;
      if (bytes > DEFAULT_MAX_CONCEPT_BYTES)
        throw new Error(SIZE_ERRORS.write(bytes));
      const vault = await authority.bind(vaultRoot(params.vault, ctx.cwd), ctx);
      await requireWriteApproval(
        params.action,
        snapshot.sourceHash,
        vault,
        params.requestPath,
        snapshot.request,
        signal,
        ctx,
      );
      const options = {
        assertAuthority: vault.assertCurrent,
        ...(signal === undefined ? {} : { signal }),
        runExclusive: <T>(
          absoluteTargetPath: string,
          mutation: () => Promise<T>,
        ) =>
          withFileMutationQueue(absoluteTargetPath, async () => {
            await vault.assertCurrent();
            return mutation();
          }),
      };
      const result =
        params.action === "create"
          ? await createConceptWithPolicy(
              vault.root,
              snapshot.request as CreateConceptRequest,
              options,
            )
          : await amendConceptWithPolicy(
              vault.root,
              snapshot.request as AmendConceptRequest,
              options,
            );
      if (!result.ok) {
        if (result.changedPaths.length > 0) {
          throw new Error(
            "Bookie write may have changed canonical files; reread and validate before retrying.",
          );
        }
        throw new Error(writeFailureMessage(result.diagnostics));
      }
      return boundedResult("bookie_write", result, "filesystem", true);
    },
  });
}

const validateTool = defineTool({
  name: "bookie_validate",
  label: "Bookie Validate",
  description:
    "Run local validation on an explicit vault, optionally against a local Git base ref. Model output is a bounded completion notice, not a validity judgment or detailed diagnostics.",
  parameters: Type.Object(
    {
      vault: Type.Optional(
        Type.String({
          minLength: 1,
          description: "Omit to use the session’s selected Bookie project.",
        }),
      ),
      baseRef: Type.Optional(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  ),
  async execute(_toolCallId, params, signal, _onUpdate, ctx) {
    const result = await validateVault(vaultRoot(params.vault, ctx.cwd), {
      ...(params.baseRef === undefined ? {} : { baseRef: params.baseRef }),
      ...(signal === undefined ? {} : { signal }),
    });
    // More mistakes than the list holds are a result, not a failure.
    if (!result.complete && !result.diagnosticsTruncated) {
      throw new Error("Bookie validation could not complete safely.");
    }
    return boundedResult(
      "bookie_validate",
      result,
      "filesystem",
      result.complete,
    );
  },
});

export default function registerBookie(pi: ExtensionAPI): void {
  const managed = createManagedMemory(pi);
  const authority = createCaptureAuthority(pi, managed.hide);
  const disclosure = createDisclosureAuthority(pi, authority.bind, managed);
  registerReattachCommand(pi, managed);
  const contextFilter = createBookieContextFilter(pi);
  const checkCheckpointSource = registerContextConsumers(
    pi,
    disclosure,
    contextFilter,
  );
  type CheckpointState =
    | { readonly status: "preparing" }
    | {
        readonly status: "pending" | "processing";
        readonly pending: PendingCheckpoint;
      };
  let checkpointState: CheckpointState | undefined;
  const checkpointTool = createCheckpointTool(
    {
      reserve() {
        if (checkpointState !== undefined) return false;
        checkpointState = { status: "preparing" };
        return true;
      },
      commit(pending) {
        if (checkpointState?.status !== "preparing") return false;
        checkpointState = { status: "pending", pending };
        return true;
      },
      release() {
        if (checkpointState?.status === "preparing")
          checkpointState = undefined;
      },
    },
    authority,
  );

  const defer = <T extends object>(tool: T): T =>
    ({ ...tool, exposure: "deferred" as const }) as T;

  pi.registerTool(
    defer(guardBookieTool(readTool, disclosure, boundedResult, contextFilter)),
  );
  pi.registerTool(
    defer(
      guardBookieTool(searchTool, disclosure, boundedResult, contextFilter, pi),
    ),
  );
  pi.registerTool(
    defer(
      guardBookieTool(validateTool, disclosure, boundedResult, contextFilter),
    ),
  );
  pi.registerTool(
    defer(
      guardBookieTool(
        createWriteTool(authority),
        disclosure,
        boundedResult,
        contextFilter,
      ),
    ),
  );
  pi.registerTool(
    defer(
      guardBookieTool(checkpointTool, disclosure, boundedResult, contextFilter),
    ),
  );

  pi.on("session_before_tree", (event) => {
    try {
      filterSummary(event.preparation);
    } catch {
      return { cancel: true };
    }
  });
  pi.on("session_before_compact", async (event, ctx) => {
    try {
      filterSummary(event.preparation);
    } catch {
      // Pi otherwise continues with the original input after a handler error.
      return { cancel: true };
    }
    if (!ctx.hasUI) return;
    if (checkpointState === undefined) {
      if (directorHere(pi)) return;
      ctx.ui.notify(
        "No prepared Bookie checkpoint is staged; compaction will continue.",
        "info",
      );
      return;
    }
    if (checkpointState.status !== "pending") return;
    const pending = checkpointState.pending;
    const processing: CheckpointState = { status: "processing", pending };
    checkpointState = processing;
    try {
      const approved = await confirmRequest(
        "Create staged Bookie checkpoint?",
        checkpointConfirmationMessage(pending),
        event.signal,
        ctx,
      );
      if (!approved) {
        ctx.ui.notify(
          "Bookie checkpoint declined; compaction will continue.",
          "info",
        );
        return;
      }
      await publishCheckpoint(
        pending,
        event.signal,
        pending.vault.assertCurrent,
      );
      ctx.ui.notify(
        "Bookie checkpoint created; compaction will continue.",
        "info",
      );
    } catch {
      if (event.signal?.aborted) {
        ctx.ui.notify(
          "Bookie checkpoint cancelled; compaction will continue.",
          "info",
        );
      } else {
        ctx.ui.notify(
          "Bookie checkpoint failed; compaction will continue.",
          "error",
        );
      }
    } finally {
      if (checkpointState === processing) checkpointState = undefined;
    }
  });

  const resetSession = () => {
    authority.reset();
    disclosure.reset();
    checkpointState = undefined;
  };
  pi.on("session_start", resetSession);
  pi.on("session_shutdown", resetSession);
  const producerBridge = registerProducerBridge(pi, authority);
  managed.install(
    async (ctx) => {
      if (!authority.canManage() || !disclosure.canManage()) return;
      const selected = await managed.get(ctx);
      if (!selected || !authority.selectManaged(selected)) return;
      const ticket = await disclosure.capture(
        selected.vault.root,
        ctx,
        "canonical",
      );
      await authority.assertManaged(selected);
      return {
        root: ticket.root,
        scope: ticket.scope,
        allows: ticket.allows,
        async assertCurrent() {
          await ticket.assertCurrent();
          await authority.assertManaged(selected);
        },
      };
    },
    async (ctx) => {
      if (!authority.canManage() || !disclosure.canManage()) return;
      const selected = await managed.get(ctx);
      if (!selected || !authority.selectManaged(selected)) return;
      const ticket = await disclosure.captureDashboard(selected);
      authority.assertPermission(selected);
      return {
        root: ticket.root,
        scope: ticket.scope,
        allows: ticket.allows,
        async assertCurrent() {
          await ticket.assertCurrent(); // looks at the same folder
          authority.assertPermission(selected);
        },
      };
    },
    (ctx, progress) => taskHistory.dashboard(ctx, progress),
  );
  const taskHistory = registerTaskHistory(
    pi,
    managed,
    authority,
    disclosure,
    contextFilter,
  );
  // A reminder names the paths of its notes, so the tool that reads them comes with it.
  const forgetReplaced = registerAutoRecall(pi, managed, disclosure, () =>
    offer("bookie_read"),
  );
  registerSubprojectRecall(pi, managed, disclosure);
  registerAutoDistill(pi, managed, authority, disclosure);
  // Declare everyday Bookie tools from Turn 1 in both Standard and Ambitious modes and the
  // rarely needed ones once the session shows a need (ADR-0025). Workspace trust, disclosure
  // authority, and approvals remain enforced at call time.
  const offer = registerToolActivation(pi);
  pi.registerTool(defer(proposeMemoryTool(pi, managed, authority, disclosure)));
  pi.registerTool(
    defer(
      rememberTool(
        pi,
        managed,
        authority,
        disclosure,
        contextFilter,
        taskHistory.noteLink,
        checkCheckpointSource,
        producerBridge.captureCheckpointResult,
        (save) =>
          registerFollowUp(
            pi,
            managed,
            authority,
            disclosure,
            () => offer("bookie_reference_read"),
            producerBridge.waitForPendingSync,
            save,
          ),
        forgetReplaced,
      ),
    ),
  );
}
