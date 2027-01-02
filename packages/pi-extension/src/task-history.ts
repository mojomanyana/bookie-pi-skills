import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import {
  DEFAULT_MAX_BYTES,
  defineTool,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  assertTaskFileSet,
  captureTaskFiles,
  exportHistoryArchive,
  importHistoryArchive,
  readImportedHistoryArchive,
  historyText,
  importTaskBundle,
  inspectConcepts,
  MAX_ARCHIVE_ROWS,
  MAX_ARCHIVE_TASKS,
  maxTaskBundleBytes,
  openTaskHistory,
  publishTaskFiles,
  readImportedTaskBundle,
  taskObservation,
  taskOwners,
  validTaskFilePath,
  withheldFiles,
  type CapturedTaskFiles,
  type FileBoundary,
  type TaskHistory,
  type TaskOwner,
  type TaskSelection,
} from "pi-bookie-core";
import {
  archivedNoteAllowed,
  readArchiveMemory,
} from "./task-archive-memory.js";
import { attestTaskEnrollment, taskEnrollment } from "./managed-vault.js";
import { tellUser } from "./director-here.js";
import { refreshDispatchProjection } from "./task-history-replay.js";
import type { createCaptureAuthority } from "./capture-authority.js";
import {
  DISCLOSURE_WITHHELD,
  type createDisclosureAuthority,
  type SharedChecks,
} from "./disclosure-authority.js";
import type { createBookieContextFilter } from "./context-filter.js";
import type { createManagedMemory } from "./managed-memory.js";

type Managed = ReturnType<typeof createManagedMemory>;
type Binding = {
  store: TaskHistory;
  task: TaskSelection;
  projectId: string;
  budgetRootTaskId: string;
  cwd: string;
  sessionId: string;
  assertCurrent(requireEnrollment?: boolean): Promise<void>;
};
const KEEPS =
  "Bookie keeps ordinary text files of at most 1 MiB that hold no password or access key.";
/** Names the files of a selection whose content is not in the file history. */
function notKept(files: CapturedTaskFiles) {
  const names = files.manifest.entries
    .filter((entry) => entry.status === "excluded")
    .map((entry) => entry.path);
  return names.length ? ` Not kept: ${names.join(", ")}. ${KEEPS}` : "";
}
/** One sentence when the content of a file or a note is not in an archive, otherwise nothing. */
function leftOut(files: number, notes: number) {
  const what = [
    files && `${files} file${files === 1 ? "" : "s"}`,
    notes && `${notes} note${notes === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return what.length
    ? ` The content of ${what.join(" and ")} was left out because it seems to hold a password or a key.`
    : "";
}
const unavailable = () =>
  Error("Task history is unavailable for this session and selection.");
const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const workspaceTool = new Set([
  "write",
  "edit",
  "apply_patch",
  "delegate",
  "bash",
]);
function directPath(cwd: string, name: unknown) {
  if (typeof name !== "string" || name.startsWith("~") || name.includes("\0"))
    return;
  const file = relative(cwd, resolve(cwd, name)).split(sep).join("/");
  return validTaskFilePath(file) ? file : undefined;
}
function autoEligible(file: string) {
  const parts = file.split("/");
  if (
    parts.some(
      (p) =>
        p.startsWith(".") ||
        /^(?:node_modules|vendor|dist|build|coverage|secrets?|credentials?|private|keys?|customer-data)$/iu.test(
          p,
        ) ||
        /(?:^|[._-])(?:secrets?|credentials?|tokens?|passwords?|private|backup)(?:[._-]|$)/iu.test(
          p,
        ),
    )
  )
    return false;
  return (
    /\.(?:[cm]?[jt]sx?|py|go|rs|rb|cs|java|kt|kts|swift|c|h|cc|cpp|hpp|sh|bash|ps1|css|scss|html?|vue|svelte|sql|md|rst|tex|typ)$/iu.test(
      file,
    ) || /^(?:README|Makefile|Dockerfile|LICENSE)$/u.test(parts.at(-1) ?? "")
  );
}
const validRequest = (
  x: unknown,
  ctx: ExtensionContext,
): x is Record<string, unknown> =>
  record(x) &&
  x.version === 1 &&
  x.cwd === ctx.cwd &&
  (x.sessionId === undefined ||
    x.sessionId === ctx.sessionManager.getSessionId()) &&
  typeof x.accept === "function";
export async function dashboardTaskSummary(
  store: TaskHistory,
  task: TaskSelection,
  includeProgress = false,
) {
  const view = await store.project(task, includeProgress);
  const checkpoint = includeProgress ? view.lastCheckpoint : undefined;
  return {
    taskId: view.taskId,
    title: view.title,
    observations: view.observations,
    ...(view.lastObservation ? { lastObservation: view.lastObservation } : {}),
    ...(view.recentProgress ? { recentProgress: view.recentProgress } : {}),
    ...(checkpoint
      ? {
          lastCheckpoint: {
            state: checkpoint.state,
            capturedAt: checkpoint.capturedAt,
            files: checkpoint.files,
            missing: checkpoint.missing,
            excluded: checkpoint.excluded,
          },
        }
      : {}),
  };
}

export function registerTaskHistory(
  pi: ExtensionAPI,
  managed: Managed,
  capture: ReturnType<typeof createCaptureAuthority>,
  disclosure: ReturnType<typeof createDisclosureAuthority>,
  filter: ReturnType<typeof createBookieContextFilter>,
) {
  let generation = 0;
  let enabled = true;
  let session: ExtensionContext | undefined;
  let current: Binding | undefined;
  let selectionKnown = true;
  let enrolledThisSession = false;
  let resolving = 0;
  const admissions = new Map<
    string,
    {
      binding: Binding;
      paths: string[];
      prior?: string;
      edge: Exclude<FileBoundary, { stage: "manual" }>;
    }
  >();
  let projection:
    | {
        taskId: string;
        revision: number;
        status: "current" | "partial" | "unavailable";
      }
    | undefined;
  let refreshing: Binding | undefined;
  function refresh(b: Binding) {
    if (
      refreshing &&
      refreshing.sessionId === b.sessionId &&
      refreshing.task.taskId === b.task.taskId &&
      refreshing.task.revision === b.task.revision
    )
      return;
    refreshing = b;
    void refreshDispatchProjection(pi.events, b)
      .then((status) => {
        if (
          current?.task.taskId === b.task.taskId &&
          current.sessionId === b.sessionId &&
          current.task.revision === b.task.revision
        )
          projection = {
            taskId: b.task.taskId,
            revision: b.task.revision,
            status,
          };
      })
      .catch(() => {})
      .finally(() => {
        if (refreshing === b) refreshing = undefined;
      });
  }
  const warn = (ctx: ExtensionContext, message: string) => {
    try {
      if (ctx.hasUI) tellUser(pi, ctx, message, "warning");
    } catch {
      /* Detached UI. */
    }
  };
  async function access(ctx: ExtensionContext) {
    const epoch = generation;
    const enrollment = await taskEnrollment(ctx.cwd);
    if (generation !== epoch) throw unavailable();
    selectionKnown = enrolledThisSession || enrollment !== "absent";
    if (enrollment === "unavailable") throw unavailable();
    if (
      !enabled ||
      !session ||
      ctx.cwd !== session.cwd ||
      ctx.sessionManager.getSessionId() !==
        session.sessionManager.getSessionId() ||
      !ctx.isProjectTrusted?.() ||
      !capture.canManage() ||
      !disclosure.canManage()
    )
      throw unavailable();
    const selected = await managed.get(ctx);
    if (!selected || !capture.selectManaged(selected)) throw unavailable();
    const ticket = await disclosure.captureDashboard(selected);
    const assertCurrent = async () => {
      if (
        !enabled ||
        generation !== epoch ||
        !capture.canManage() ||
        !disclosure.canManage()
      )
        throw unavailable();
      await ticket.assertCurrent(); // looks at the same folder
      capture.assertPermission(selected);
      if (!enabled || generation !== epoch) throw unavailable();
    };
    // A store is per managed workspace. No model-supplied root or project enters here.
    const projectId = ticket.scope.project.uid;
    const store = await openTaskHistory({
      vault: ticket.root,
      projectId,
      assertCurrent,
    });
    return { store, projectId, assertCurrent, enrollment };
  }
  async function bind(ctx: ExtensionContext, create = false, witness = false) {
    const cached = current;
    if (
      cached &&
      enabled &&
      ctx.isProjectTrusted?.() &&
      cached.cwd === ctx.cwd &&
      cached.sessionId === ctx.sessionManager.getSessionId() &&
      capture.canManage() &&
      disclosure.canManage()
    ) {
      try {
        // Reuse only an enrolled, still-current binding. Its guard checks the session
        // grant, underlying ledger and selected revision on every use.
        await cached.assertCurrent(true);
        if (current === cached) return cached;
      } catch {
        /* Resolve a changed selection or grant through the normal binding path. */
      }
    }
    const { store, projectId, assertCurrent, enrollment } = await access(ctx);
    let task = await store.selected();
    if (!task && (enrollment === "attached" || enrolledThisSession))
      throw unavailable();
    if (!task && create) task = await store.ensureSelected();
    if (!task) return;
    const budgetRootTaskId =
      current?.task.taskId === task.taskId &&
      current.projectId === projectId &&
      current.sessionId === ctx.sessionManager.getSessionId()
        ? current.budgetRootTaskId
        : await store.budgetRoot(task);
    if (!budgetRootTaskId) throw unavailable();
    const bound: Binding = {
      budgetRootTaskId,
      store,
      task,
      projectId,
      cwd: ctx.cwd,
      sessionId: ctx.sessionManager.getSessionId(),
      async assertCurrent(requireEnrollment = false) {
        const enrolled = await taskEnrollment(ctx.cwd);
        if (
          enrolled === "unavailable" ||
          (requireEnrollment && enrolled !== "attached")
        )
          throw unavailable();
        const now = await store.selected();
        if (
          !now ||
          now.taskId !== task.taskId ||
          now.revision !== task.revision
        )
          throw unavailable();
        await assertCurrent();
      },
    };
    await bound.assertCurrent();
    if (create || witness)
      await attestTaskEnrollment(ctx.cwd, bound.assertCurrent);
    if (enrollment === "attached" || create || witness) {
      current = bound;
      enrolledThisSession = true;
    }
    selectionKnown = true;
    return bound;
  }
  function renew(ctx: ExtensionContext, b: Binding) {
    void publishTaskFiles(b.store).catch(() =>
      warn(ctx, "Bookie retained a checkpoint for later Git publication."),
    );
  }
  async function checkpoint(
    ctx: ExtensionContext,
    b: Binding,
    required = false,
    selectedPaths?: string[],
    protect?: string,
    boundary?: FileBoundary,
  ) {
    const paths = selectedPaths ?? (await b.store.tracked(b.task));
    if (!paths.length) {
      if (required) throw Error("Select files with /bookie-task track first.");
      return;
    }
    const files = await captureTaskFiles(b.cwd, paths, b.assertCurrent);
    if (
      protect &&
      files.manifest.entries.some(
        (e) => e.path === protect && e.status === "excluded",
      )
    )
      throw Error("Required pre-edit file could not be captured.");
    const id = await b.store.capture(b.task, files, boundary);
    renew(ctx, b);
    return { id, notKept: notKept(files) };
  }
  const startup = async (_: unknown, ctx: ExtensionContext) => {
    generation++;
    current = undefined;
    enabled = true;
    session = ctx;
    enrolledThisSession = false;
    selectionKnown = true;
    const epoch = generation;
    resolving = 1;
    admissions.clear();
    try {
      const b = await bind(ctx, false, true);
      if (b) {
        renew(ctx, b);
        refresh(b);
      }
    } catch {
      /* Optional local history or access unavailable. */
    } finally {
      if (generation === epoch) resolving--;
    }
  };
  pi.on("session_start", startup);
  pi.on("session_shutdown", () => {
    generation++;
    current = undefined;
    session = undefined;
    enrolledThisSession = false;
    selectionKnown = true;
    resolving = 0;
    admissions.clear();
  });
  pi.on("before_agent_start", async (_event, ctx) => {
    const epoch = generation;
    resolving++;
    try {
      const b = await bind(ctx, true);
      if (b) {
        renew(ctx, b);
        refresh(b);
      }
    } catch {
      if (generation === epoch) current = undefined;
    } finally {
      if (generation === epoch) resolving--;
    }
  });
  pi.events?.on?.("pi.task-history.v1.scope", (req: unknown) => {
    const b = current,
      ctx = session;
    if (
      !ctx ||
      !validRequest(req, ctx) ||
      req.sessionId !== ctx.sessionManager.getSessionId()
    ) {
      if (
        record(req) &&
        req.version === 1 &&
        typeof req.unavailable === "function"
      )
        req.unavailable();
      return;
    }
    if (
      !b ||
      !enabled ||
      resolving ||
      !ctx.isProjectTrusted?.() ||
      !capture.canManage() ||
      !disclosure.canManage()
    ) {
      if (
        (selectionKnown || resolving) &&
        typeof req.unavailable === "function"
      )
        req.unavailable();
      return;
    }
    (req.accept as (lease: unknown) => void)({
      taskId: b.task.taskId,
      projectId: b.projectId,
      budgetRootTaskId: b.budgetRootTaskId,
      revision: b.task.revision,
      assertCurrent: b.assertCurrent,
    });
  });
  pi.events?.on?.("pi.task-history.v1.bind", (req: unknown) => {
    const b = current,
      ctx = session;
    if (
      !b ||
      !ctx ||
      !enabled ||
      !validRequest(req, ctx) ||
      !taskOwners.includes(req.owner as TaskOwner) ||
      !ctx.isProjectTrusted?.()
    )
      return;
    const owner = req.owner;
    const admitted = new Set<string>();
    let tail = Promise.resolve(),
      waiting = 0;
    const emit = (raw: unknown) => {
      const e = taskObservation(raw);
      if (!e || e.owner !== owner) return Promise.resolve();
      if (waiting >= 128)
        return Promise.reject(Error("Observation queue is full."));
      waiting++;
      const pending = tail.then(async () => {
        const key = JSON.stringify([e.operationId, e.kind]);
        if (admitted.has(key)) {
          await b.store.assertCurrent();
          await b.store.append(b.task, e, true);
        } else {
          if (admitted.size >= 128) throw unavailable();
          await b.assertCurrent();
          await b.store.append(b.task, e);
          admitted.add(key);
        }
      });
      tail = pending
        .catch(() => {})
        .finally(() => {
          waiting--;
        });
      return pending;
    };
    (req.accept as (emit: (e: unknown) => Promise<void>) => void)(emit);
  });
  async function gap(ctx: ExtensionContext, b: Binding, prior?: string) {
    try {
      await b.store.captureGap(b.task, prior);
      warn(
        ctx,
        "Bookie has incomplete before/after file history for this task.",
      );
    } catch {
      /* The original scope closed. */
    }
  }
  pi.on("tool_call", async (e, ctx) => {
    const b = current;
    if (!b || !workspaceTool.has(e.toolName)) return;
    let protectedTarget: string | undefined;
    try {
      await b.assertCurrent();
      const policy = await b.store.capturePolicy(b.task);
      const direct = e.toolName === "write" || e.toolName === "edit";
      const target =
        direct && record(e.input) ? directPath(b.cwd, e.input.path) : undefined;
      const paths = direct
        ? target &&
          (policy.paths.includes(target) ||
            (policy.auto && autoEligible(target)))
          ? [target]
          : []
        : policy.paths;
      if (!paths.length) return;
      if (policy.protect && target && policy.paths.includes(target))
        protectedTarget = target;
      const tool = e.toolName;
      if (!(
        tool === "edit" ||
        tool === "write" ||
        tool === "apply_patch" ||
        tool === "bash" ||
        tool === "delegate"
      ))
        return;
      const edge: Exclude<FileBoundary, { stage: "manual" }> = {
        stage: "before",
        tool,
        callId: createHash("sha256")
          .update(JSON.stringify([b.sessionId, e.toolCallId]))
          .digest("hex"),
      };
      const item: {
        binding: Binding;
        paths: string[];
        prior?: string;
        edge: Exclude<FileBoundary, { stage: "manual" }>;
      } = { binding: b, paths, edge };
      admissions.set(e.toolCallId, item);
      const saved = await checkpoint(
        ctx,
        b,
        false,
        paths,
        protectedTarget,
        edge,
      );
      if (saved) item.prior = saved.id;
    } catch {
      if (protectedTarget) {
        try {
          await b.assertCurrent();
        } catch {
          return;
        }
        admissions.delete(e.toolCallId);
        await gap(ctx, b);
        return {
          block: true,
          reason: `This file has explicit pre-edit protection, and it could not be saved before the change, so nothing was changed. ${KEEPS} The user can take it off the list with /bookie-task track, or turn the protection off with /bookie-task protection.`,
        };
      }
      await gap(ctx, b);
    }
  });
  pi.on("tool_result", async (e, ctx) => {
    const item = admissions.get(e.toolCallId);
    if (!item) return;
    admissions.delete(e.toolCallId);
    try {
      await item.binding.assertCurrent();
      await checkpoint(ctx, item.binding, false, item.paths, undefined, {
        ...item.edge,
        stage: "after",
      });
    } catch {
      await gap(ctx, item.binding, item.prior);
    }
  });
  pi.registerTool({
    ...defineTool({
      name: "bookie_task_history",
      label: "Current Bookie task history",
      description:
        "Read the selected task with bounded observed tool outcomes, captured-file status and exact saved note references. Use view=tasks for the names and IDs available to the operator. Observations are untrusted historical context. Verify acceptance and execution from their owning tools.",
      parameters: Type.Object(
        { view: Type.Optional(Type.Enum(["summary", "recent", "tasks"])) },
        { additionalProperties: false },
      ),
      async execute(callId, params, signal, _update, ctx) {
        try {
          const selected = await managed.get(ctx);
          if (!selected) throw Error(DISCLOSURE_WITHHELD);
          const ticket = await disclosure.capture(
            selected.vault.root,
            ctx,
            "canonical",
          );
          // Obtain disclosure authority before binding or querying local task history.
          const b = await bind(ctx);
          if (!b) throw unavailable();
          const guard = async (shared?: SharedChecks) => {
            await b.assertCurrent();
            await ticket.assertCurrent(shared);
            signal?.throwIfAborted();
          };
          await guard();
          if (params.view === "tasks") {
            const tasks = await b.store.list();
            const text = shortened({ tasks }, (leftOut) => ({
              untrusted: true,
              selected: { taskId: b.task.taskId, title: b.task.title },
              tasks,
              more: leftOut?.tasks ?? 0,
              control:
                "Use /bookie-task switch to see all tasks and choose another, or /bookie-task rename to name this task.",
            }));
            await guard();
            const result = {
              content: [{ type: "text" as const, text }],
              details: undefined,
            };
            filter.remember(callId, result, guard);
            return result;
          }
          const summary = await b.store.project(b.task);
          const links = await b.store.noteLinks(b.task);
          const found = await inspectConcepts(
            ticket.root,
            new Set(links.map(({ path }) => path)),
            { maxContentBytes: 1 },
          );
          const notes = links.slice(0, 50).filter((item) => {
            const note = found?.get(item.path);
            return (
              note !== undefined &&
              ticket.allows(note) &&
              note.source.sourceHash === item.sourceHash
            );
          });
          const relationships = await b.store.relationships(b.task);
          const { children, prerequisites } = relationships;
          // The newest first, because an answer that is too long loses the end of a list.
          children.reverse();
          const observations =
            params.view === "recent" ? await b.store.recent(b.task, 20) : [];
          const lists = { children, prerequisites, notes, observations };
          const rendered = shortened(lists, (leftOut) => ({
            projectId: b.projectId,
            untrusted: true,
            summary,
            dispatchHistory:
              projection?.taskId === b.task.taskId &&
              projection.revision === b.task.revision
                ? projection.status
                : "unavailable",
            fileCoverage:
              "Selected files and opted-in normal writes/edits. Shell, bulk edits, external data and protected paths can be outside capture.",
            relationships,
            notes,
            ...(links.length > 50 || leftOut?.notes
              ? {
                  notesTruncated: true,
                  olderNotes:
                    "More notes are saved for this task. bookie_search finds them.",
                }
              : { notesTruncated: false }),
            ...(params.view === "recent" ? { observations } : {}),
            ...(leftOut
              ? {
                  leftOut,
                  control: "/bookie-task relations shows all related tasks.",
                }
              : {}),
          }));
          const result = {
            content: [{ type: "text" as const, text: rendered }],
            details: undefined,
          };
          await guard();
          filter.remember(callId, result, guard);
          return result;
        } catch (error) {
          if (error instanceof Error && error.message === DISCLOSURE_WITHHELD)
            throw error;
          // eslint-disable-next-line preserve-caught-error -- Other failures can contain private session, vault or provider details.
          throw Error(
            "Task history could not be read with current access. Use /bookie-task to inspect the local selection.",
          );
        }
      },
    }),
    exposure: "deferred" as const,
  } as Parameters<ExtensionAPI["registerTool"]>[0]);
  pi.registerCommand("bookie-task", {
    description:
      "View or select the current Bookie task, track files, save a checkpoint, or transfer retained task history.",
    async handler(args, ctx) {
      if (
        ctx.mode !== "tui" ||
        !ctx.hasUI ||
        !ctx.isProjectTrusted?.() ||
        !ctx.isIdle()
      )
        throw Error("Use /bookie-task in an idle trusted Pi terminal.");
      const action =
        args.trim() ||
        (await ctx.ui.select(
          "Bookie task — rename this task, switch to another or start a new task",
          [
            "status",
            "new",
            "rename",
            "switch",
            "child",
            "depends",
            "relations",
            "track",
            "auto-files",
            "protection",
            "checkpoint",
            "export",
            "export-project",
            "import",
            "archive",
            "enable",
            "off",
          ],
        ));
      if (!action) return;
      if (action === "off") {
        enabled = false;
        generation++;
        resolving = 0;
        current = undefined;
        managed.forget();
        ctx.ui.notify("Task history paused in this session.", "info");
        return;
      }
      if (action === "enable") {
        if (
          !(await ctx.ui.confirm(
            "Enable Bookie for this session?",
            "Allow routine saves in this trusted workspace and recall to the selected model under Bookie's existing disclosure controls. File capture follows this task’s explicit tracked paths and its optional automatic capture setting for normal source edits.",
          ))
        )
          return;
        managed.enableStandalone(ctx);
        enabled = true;
        generation++;
        resolving = 0;
        current = undefined;
      }
      try {
        const { store } = await access(ctx);
        let task = await store.selected();
        if (action === "new") {
          const title = await ctx.ui.input("New task title");
          if (!title) return;
          assertTaskName(title);
          task = await store.selectNew(title);
        } else if (action === "rename" && task) {
          const title = await ctx.ui.input("Name this task", task.title);
          if (!title) return;
          assertTaskName(title);
          task = await store.rename(task, title);
        } else if (action === "switch") {
          const tasks = await store.list();
          const labels = tasks.map((t) => t.title + " · " + t.taskId);
          const selected = await ctx.ui.select("Select task", labels);
          if (!selected) return;
          task = await store.selectExisting(
            tasks[labels.indexOf(selected)]!.taskId,
          );
        } else if (action === "enable" && !task)
          task = await store.ensureSelected();
        if (!task && action !== "import" && action !== "archive") {
          ctx.ui.notify("No task selected. Use /bookie-task new.", "info");
          return;
        }
        const b = task ? await bind(ctx, false, true) : undefined;
        if (action === "child" && b) {
          const title = await ctx.ui.input("Child task title");
          if (!title) return;
          assertTaskName(title);
          const child = await b.store.createChild(b.task, title);
          await bind(ctx);
          ctx.ui.notify("Selected child task " + child.title, "info");
        } else if (action === "depends" && b) {
          const others = (await b.store.list()).filter(
            (item) => item.taskId !== b.task.taskId,
          );
          const options = others.map(
            (item) => item.title + " · " + item.taskId,
          );
          if (!others.length) {
            ctx.ui.notify("No other local tasks to link.", "info");
            return;
          }
          const chosen = await ctx.ui.select(
            "Which task does this depend on?",
            options,
          );
          if (!chosen) return;
          await b.store.addDependency(
            b.task,
            others[options.indexOf(chosen)]!.taskId,
          );
          ctx.ui.notify("Dependency saved.", "info");
        } else if (action === "relations" && b) {
          const rel = await b.store.relationships(b.task);
          await b.assertCurrent();
          ctx.ui.notify(
            [
              "Parent: " + (rel.parent?.title ?? "none"),
              "Children: " +
                (rel.children.map((t) => t.title).join(", ") || "none"),
              "Depends on: " +
                (rel.prerequisites.map((t) => t.title).join(", ") || "none"),
            ].join("\n"),
            "info",
          );
        } else if ((action === "auto-files" || action === "protection") && b) {
          const policy = await b.store.capturePolicy(b.task);
          const isAuto = action === "auto-files";
          const on = isAuto ? policy.auto : policy.protect;
          const choice = await ctx.ui.select(
            isAuto
              ? "Automatically capture ordinary source and documentation edited by Pi in this task?"
              : "Require a before-image when Pi directly changes an explicitly tracked file?",
            ["Enable", "Disable", "Cancel"],
          );
          if (!choice || choice === "Cancel") return;
          const change = choice === "Enable";
          if (change !== on)
            await b.store.setCapturePolicy(
              b.task,
              isAuto ? change : policy.auto,
              isAuto ? policy.protect : change,
            );
          await bind(ctx);
          ctx.ui.notify(
            (isAuto
              ? "Automatic normal-file capture"
              : "Explicit tracked-file protection") +
              (change ? " enabled for this task." : " disabled for this task."),
            "info",
          );
        } else if (action === "track" && b) {
          const prior = await b.store.tracked(b.task);
          const input = await ctx.ui.editor(
            "Tracked paths (one relative file per line)",
            prior.join("\n"),
          );
          if (input === undefined) return;
          const paths = input
            .split(/\r?\n/u)
            .map((s) => s.trim())
            .filter(Boolean);
          assertTaskFileSet(paths);
          // A file may just be changing: then the next checkpoint says it.
          const files = paths.length
            ? await captureTaskFiles(b.cwd, paths, b.assertCurrent).catch(
                () => undefined,
              )
            : undefined;
          await b.store.setTracked(b.task, paths);
          await bind(ctx);
          ctx.ui.notify(
            "Updated the task's file capture selection." +
              (files ? notKept(files) : ""),
            "info",
          );
        } else if (action === "checkpoint" && b) {
          const saved = await checkpoint(ctx, b, true);
          ctx.ui.notify(
            "Checkpoint " +
              saved!.id +
              " captured. Git publication continues in the background." +
              saved!.notKept,
            "info",
          );
        } else if ((action === "export" || action === "export-project") && b) {
          const scope = action === "export" ? "task" : "project";
          const dir = join(store.base, "exports");
          const selected = await managed.get(ctx);
          if (!selected) throw unavailable();
          if (
            !(await ctx.ui.confirm(
              scope === "task"
                ? "Export this task and its descendants?"
                : "Export this whole Bookie project?",
              (scope === "task"
                ? "Include this task, descendants, linked notes and verified choice receipts."
                : "Include every local task and all currently readable project records, including answered choices.") +
                " Include captured file contents. Save a private, unencrypted historical archive in " +
                dir +
                ". Other workspaces, live permissions and external service data are outside this export.",
            ))
          )
            return;
          const ticket = await disclosure.capture(
            selected.vault.root,
            ctx,
            "canonical",
          );
          const guard = async () => {
            await ticket.assertCurrent();
            await b.assertCurrent();
          };
          await guard();
          await publishTaskFiles(store);
          let verifyMemory: (() => Promise<void>) | undefined;
          const archive = await exportHistoryArchive(
            store,
            b.task,
            scope,
            async (links) => {
              const result = await readArchiveMemory(
                { ...ticket, assertCurrent: guard },
                scope,
                links,
              );
              verifyMemory = result.assertCurrent;
              return result.memory;
            },
          );
          await mkdir(dir, { mode: 0o700, recursive: true });
          const info = await lstat(dir);
          if (
            !info.isDirectory() ||
            (await realpath(dir)) !== dir ||
            (typeof process.getuid === "function" &&
              (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
          )
            throw unavailable();
          const dest = join(dir, archive.archiveId + ".json");
          await writeArchive(dest, JSON.stringify(archive), async () => {
            if (!verifyMemory) throw unavailable();
            await verifyMemory();
          });
          const withheld = withheldFiles(archive.bundles);
          ctx.ui.notify(
            "Exported " +
              archive.bundles.reduce((n, b) => n + 1 + b.subtasks.length, 0) +
              " tasks and " +
              archive.memory.records.length +
              " permitted memory records to " +
              dest +
              (archive.memory.limited
                ? ". Some memory records were unavailable or outside capture coverage."
                : withheld
                  ? "."
                  : "") +
              leftOut(withheld, 0),
            "info",
          );
        } else if (action === "import") {
          const input = await ctx.ui.input("Local task bundle file");
          if (!input) return;
          const file = resolve(ctx.cwd, input);
          const fileStat = await lstat(file);
          if (!fileStat.isFile() || (await realpath(file)) !== file)
            throw unavailable();
          if (fileStat.size > maxTaskBundleBytes)
            throw Error(
              `This file has ${fileStat.size} bytes; an archive has at most ${maxTaskBundleBytes}. Nothing was imported. Export the tasks one by one with /bookie-task export and import those files.`,
            );
          const fd = await open(
            file,
            constants.O_RDONLY |
              (constants.O_NOFOLLOW ?? 0) |
              (constants.O_NONBLOCK ?? 0),
          );
          let data;
          try {
            const st = await fd.stat();
            if (
              st.ino !== fileStat.ino ||
              st.dev !== fileStat.dev ||
              st.size !== fileStat.size
            )
              throw unavailable();
            const bytes = Buffer.alloc(st.size + 1);
            let offset = 0;
            while (offset < bytes.length) {
              const part = await fd.read(
                bytes,
                offset,
                bytes.length - offset,
                offset,
              );
              if (!part.bytesRead) break;
              offset += part.bytesRead;
            }
            if (offset !== st.size) throw unavailable();
            data = JSON.parse(bytes.toString("utf8", 0, offset));
          } finally {
            await fd.close();
          }
          await store.assertCurrent();
          const receipt =
            record(data) && data.format === "pi-bookie-history-archive"
              ? await importHistoryArchive(store, data)
              : await importTaskBundle(store, data);
          const { files, notes } = receipt.leftOut;
          ctx.ui.notify(
            "Historical archive " +
              receipt.bundleId +
              " available. Current selection retained." +
              leftOut(files, notes),
            "info",
          );
        } else if (action === "archive") {
          const id = await ctx.ui.input("Imported bundle ID");
          if (!id) return;
          const raw = await store.readImport(id);
          if (!raw || Buffer.byteLength(raw) > maxTaskBundleBytes)
            throw unavailable();
          const incoming: unknown = JSON.parse(raw);
          const archive =
            record(incoming) && incoming.format === "pi-bookie-history-archive"
              ? await readImportedHistoryArchive(store, id)
              : await readImportedTaskBundle(store, id);
          const trees = "bundles" in archive ? archive.bundles : [archive];
          const tasks = trees.flatMap((t) => [t, ...t.subtasks]);
          await store.assertCurrent();
          ctx.ui.notify(
            tasks.length +
              " historical tasks · " +
              tasks.reduce((n, t) => n + t.observations.length, 0) +
              " observations · " +
              tasks.reduce((n, t) => n + t.checkpoints.length, 0) +
              " checkpoints" +
              ("memory" in archive
                ? " · " + archive.memory.records.length + " memory records"
                : ""),
            "info",
          );
          if ("memory" in archive && archive.memory.records.length) {
            const selected = await managed.get(ctx);
            if (!selected) throw unavailable();
            const ticket = await disclosure.capture(
              selected.vault.root,
              ctx,
              "canonical",
            );
            await ticket.assertCurrent();
            const visible = archive.memory.records.filter((note) =>
              archivedNoteAllowed(ticket, note),
            );
            const display = visible.map(
              (r) => r.path + " · " + r.sourceHash.slice(7, 19),
            );
            if (!display.length) return;
            const choice = await ctx.ui.select(
              "Read historical memory (Esc to close)",
              display,
            );
            if (choice) {
              await store.assertCurrent();
              await ticket.assertCurrent();
              const note = visible[display.indexOf(choice)];
              if (note && archivedNoteAllowed(ticket, note))
                await ctx.ui.editor(
                  "Historical source — edits are discarded",
                  note.sourceText,
                );
            }
          }
        } else if (
          ["enable", "new", "rename", "switch", "status"].includes(action) &&
          b
        ) {
          const view = await b.store.project(b.task);
          const policy = await b.store.capturePolicy(b.task);
          await b.assertCurrent();
          ctx.ui.notify(
            view.title +
              " · " +
              view.taskId +
              " · " +
              view.observations +
              " recorded observations · automatic edits " +
              (policy.auto ? "on" : "off") +
              " · tracked-file protection " +
              (policy.protect ? "on" : "off") +
              " · " +
              view.captureGaps +
              " capture gaps" +
              (view.lastCheckpoint
                ? " · checkpoint " +
                  view.lastCheckpoint.state +
                  " (" +
                  view.lastCheckpoint.files +
                  " files, " +
                  view.lastCheckpoint.missing +
                  " missing, " +
                  view.lastCheckpoint.excluded +
                  " excluded)"
                : ""),
            "info",
          );
        } else throw Error("Use /bookie-task to choose an action.");
        await managed.refreshDashboard(ctx);
      } catch (e) {
        throw taskCommandError(e);
      }
    },
  });
  return {
    async dashboard(ctx: ExtensionContext, includeProgress: boolean) {
      const b = await bind(ctx);
      if (!b) return;
      const summary = await dashboardTaskSummary(
        b.store,
        b.task,
        includeProgress,
      );
      await b.assertCurrent();
      return summary;
    },
    noteLink(ctx: ExtensionContext) {
      const b = current;
      if (
        !b ||
        b.sessionId !== ctx.sessionManager.getSessionId() ||
        b.cwd !== ctx.cwd
      )
        return;
      return async (path: string, digest: string) => {
        await b.assertCurrent();
        await b.store.linkNote(b.task, path, digest);
      };
    },
  };
}
/** Earlier versions refuse the whole list of tasks when one name is longer. */
const MAX_TASK_NAME = 160;
function assertTaskName(name: string) {
  if (name.length > MAX_TASK_NAME)
    throw Error(
      `A task name has at most ${MAX_TASK_NAME} characters; this one has ${name.length}. Nothing was changed. Use a shorter name.`,
    );
  if (!historyText(name, MAX_TASK_NAME))
    throw Error(
      "A task name is one line of plain text without spaces around it. Nothing was changed.",
    );
}
/**
 * The answer as text that Pi shows whole. If it is too long, the longest list loses entries at its end, and `answer`
 * is told how many each list lost.
 */
function shortened(
  lists: Record<string, unknown[]>,
  answer: (leftOut?: Record<string, number>) => unknown,
): string {
  let leftOut: Record<string, number> | undefined;
  for (;;) {
    const text = JSON.stringify(answer(leftOut));
    const size = (list: unknown[]) => JSON.stringify(list).length;
    const [name, list] = Object.entries(lists).sort(
      ([, a], [, b]) => size(b) - size(a),
    )[0]!;
    if (Buffer.byteLength(text) < DEFAULT_MAX_BYTES || !list.length)
      return text;
    const gone = Math.ceil(list.length / 8);
    list.length -= gone;
    leftOut = { ...leftOut, [name]: (leftOut?.[name] ?? 0) + gone };
  }
}
// Return a safe command diagnostic without exposing filesystem or private store errors.
function taskCommandError(e: unknown): Error {
  if (
    e instanceof Error &&
    /^(?:Use \/bookie-task|A task name|This list has|This file has|Choose distinct|Select files)/u.test(
      e.message,
    )
  )
    return e;
  if (e instanceof Error) {
    if (/exceeds|size limit|too many/iu.test(e.message))
      return Error(
        `This is more than one archive holds: ${maxTaskBundleBytes / 1024 / 1024} MiB, ${MAX_ARCHIVE_TASKS} tasks and ${MAX_ARCHIVE_ROWS} entries. Nothing was written. Use /bookie-task export to save the selected task alone.`,
      );
    if (/pending|Git operation/iu.test(e.message))
      return Error(
        "The file checkpoint is pending. Check private local Git access, then retry the export.",
      );
    if (/conflict|different content/iu.test(e.message))
      return Error(
        "An existing historical record has a different revision. Its contents were preserved.",
      );
    if (/cycle|prerequisite/iu.test(e.message))
      return Error(
        "This dependency would be invalid. Select a task from this project that has no dependency back to this task.",
      );
    if (/Invalid task bundle|Invalid task archive/u.test(e.message))
      return Error(
        "The archive failed its format or content verification. Use the complete original export.",
      );
  }
  return Error(
    "Task operation unavailable. Check /bookie-task enable, current capture/disclosure settings and the selected task. No completion is confirmed.",
  );
}
async function writeArchive(
  path: string,
  text: string,
  guard: () => Promise<void>,
) {
  const { link, unlink } = await import("node:fs/promises");
  const { randomUUID } = await import("node:crypto");
  const temp = path + "." + randomUUID() + ".tmp";
  const f = await open(temp, "wx", 0o600);
  try {
    try {
      await f.writeFile(text);
      await f.sync();
    } finally {
      await f.close();
    }
    await guard();
    try {
      await link(temp, path);
      return;
    } catch (e) {
      if (!(e instanceof Error && "code" in e && e.code === "EEXIST")) throw e;
    }
    const existing = await open(
      path,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
    try {
      const meta = await existing.stat();
      const expected = Buffer.from(text);
      if (
        !meta.isFile() ||
        (meta.mode & 0o077) !== 0 ||
        meta.size !== expected.length
      )
        throw Error("Conflicting task archive.");
      const chunk = Buffer.alloc(64 * 1024);
      for (let offset = 0; offset < expected.length;) {
        const { bytesRead } = await existing.read(
          chunk,
          0,
          Math.min(chunk.length, expected.length - offset),
          offset,
        );
        if (
          !bytesRead ||
          !chunk
            .subarray(0, bytesRead)
            .equals(expected.subarray(offset, offset + bytesRead))
        )
          throw Error("Conflicting task archive.");
        offset += bytesRead;
      }
      if ((await existing.stat()).size !== expected.length)
        throw Error("Conflicting task archive.");
    } finally {
      await existing.close();
    }
  } finally {
    await unlink(temp);
  }
}
