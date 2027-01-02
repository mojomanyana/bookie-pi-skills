import { existsSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { containsDetectedSecret } from "pi-bookie-core";
import { createActivityIdentity } from "./checkpoint-metadata.js";
import {
  readEcosystemConfig,
  resolveFastModelCandidates,
  type EcosystemConfig,
} from "./ecosystem-config.js";
import type { createManagedMemory } from "./managed-memory.js";
import type { createCaptureAuthority } from "./capture-authority.js";
import type { createDisclosureAuthority } from "./disclosure-authority.js";
import { directorHere } from "./director-here.js";
import { MAX_LINE, MAX_TITLE, shorten } from "./open-choice.js";

/** What the model for summaries reads at most: this many answers, and this many characters in all. */
const RECENT_ANSWERS = 20;
const MAX_DIGEST = 60_000;
/** Only a model that repeats itself without end writes more. A note file above 1 MiB would block the whole memory. */
const MAX_SUMMARY = 100_000;

interface DistillationMessage {
  content?: Array<{ type?: string; text?: string }>;
  stopReason?: string;
}

interface StreamModelRegistry {
  find?(provider: string, id: string): unknown;
  hasConfiguredAuth?(model: unknown): boolean;
  getAvailable?(): ReadonlyArray<{ provider?: string; id?: string }>;
  streamSimple?(
    model: unknown,
    context: {
      messages: Array<{
        role: string;
        content: Array<{ type: string; text: string }>;
        timestamp: number;
      }>;
    },
    options?: { signal?: AbortSignal; reasoning?: string },
  ): {
    result(): Promise<DistillationMessage>;
  };
}

function isModelAuthenticated(
  registry: StreamModelRegistry | undefined,
  model: unknown,
  provider: string,
  modelId: string,
): boolean {
  if (typeof registry?.hasConfiguredAuth === "function") {
    return Boolean(registry.hasConfiguredAuth(model));
  }
  if (typeof registry?.getAvailable === "function") {
    return registry
      .getAvailable()
      .some((m) => m?.provider === provider && m?.id === modelId);
  }
  return true;
}

function findFastModel(
  registry: StreamModelRegistry | undefined,
  spec: string,
): unknown {
  const separator = spec.search(/[/:]/);
  if (separator < 1) return undefined;
  const provider = spec.slice(0, separator).trim();
  const modelId = spec.slice(separator + 1).trim();
  if (!modelId) return undefined;
  const found = registry?.find?.(provider, modelId);
  if (!found) return undefined;
  return isModelAuthenticated(registry, found, provider, modelId)
    ? found
    : undefined;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (b): b is { type: string; text: string } =>
        typeof b === "object" &&
        b !== null &&
        (b as { type?: unknown }).type === "text" &&
        typeof (b as { text?: unknown }).text === "string",
    )
    .map((b) => b.text)
    .join(" ");
}

/** One message for the summary. A message that seems to hold a key is left out, and the others still count. */
function messageLine(content: unknown): string {
  const text = messageText(content).replace(/\s+/g, " ").trim();
  return containsDetectedSecret(text)
    ? "(left out: this message seems to hold a password or a key)"
    : shorten(text, MAX_LINE);
}

function collectBranchDigest(ctx: ExtensionContext, max = MAX_DIGEST): string {
  const branch = ctx.sessionManager?.getBranch?.() ?? [];
  // A single user request can drive hundreds of tool turns. Preserve its intent and
  // a bounded recent activity summary. Tool arguments, output and reasoning stay private.
  const recent: unknown[] = [];
  const counts = new Map<string, { ok: number; failed: number }>();
  const task = branch.findLast(
    (entry) => entry.type === "message" && entry.message.role === "user",
  );
  const taskText =
    task?.type === "message" && task.message.role === "user"
      ? messageLine(task.message.content)
      : "";
  // What came before the last compaction is in an earlier checkpoint.
  const start = branch.findLastIndex((entry) => entry.type === "compaction");
  for (const entry of branch.slice(start + 1)) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "toolResult") {
      const name = /^[a-zA-Z0-9_-]{1,64}$/.test(message.toolName)
        ? message.toolName
        : "other";
      const count = counts.get(name) ?? { ok: 0, failed: 0 };
      if (message.isError) count.failed++;
      else count.ok++;
      counts.set(name, count);
    } else if (message.role === "assistant") {
      if (messageText(message.content).trim()) recent.push(message.content);
    }
  }
  const answers = recent
    .slice(-RECENT_ANSWERS)
    .map((content) => `ASSISTANT: ${messageLine(content)}`);
  const tools = [...counts]
    .map(([name, { ok, failed }]) => `${name} (${ok} OK, ${failed} failed)`)
    .join(", ");
  const digest = () => {
    const leftOut = recent.length - answers.length;
    return [
      ...(taskText ? [`USER: ${taskText}`] : []),
      ...(leftOut ? [`(${leftOut} earlier answers are left out)`] : []),
      ...answers,
      ...(tools ? [`Observed recent tool results: ${tools}`] : []),
    ].join("\n");
  };
  // The task comes first and the latest answers count most: the oldest answers go.
  while (digest().length > max && answers.length > 1) answers.shift();
  return shorten(digest(), max);
}

function slugTitle(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "checkpoint"
  );
}

export async function distillSessionCheckpoint(
  ctx: ExtensionContext,
  vaultRoot: string,
  signal?: AbortSignal,
): Promise<{ saved: boolean; path?: string; reason?: string }> {
  if (signal?.aborted) return { saved: false, reason: "cancelled" };
  const digest = collectBranchDigest(ctx);
  if (digest.length < 40)
    return { saved: false, reason: "insufficient-history" };
  if (containsDetectedSecret(digest)) {
    return { saved: false, reason: "secret-detected-in-history" };
  }
  const registry = (ctx as unknown as { modelRegistry?: StreamModelRegistry })
    .modelRegistry;
  const fallback = (ctx as unknown as { model?: unknown }).model;
  let ecoConfig: EcosystemConfig | undefined;
  try {
    ecoConfig = readEcosystemConfig(process.env);
  } catch {
    return { saved: false, reason: "invalid-ecosystem-config" };
  }
  const candidates = resolveFastModelCandidates(process.env, ecoConfig ?? {});
  let model: unknown;
  if (candidates.length === 0) {
    model = fallback;
  } else {
    for (const candidate of candidates) {
      if (candidate === "session") {
        model = fallback;
        break;
      }
      const found = findFastModel(registry, candidate);
      if (found) {
        model = found;
        break;
      }
    }
    if (!model) return { saved: false, reason: "fast-model-unavailable" };
  }
  if (!model || typeof registry?.streamSimple !== "function") {
    return { saved: false, reason: "model-unavailable" };
  }
  // A small model gets no more than it can read. One token holds two characters or more.
  const { contextWindow } = model as { contextWindow?: number };
  const room = Math.min(MAX_DIGEST, (contextWindow ?? MAX_DIGEST) * 2);
  const prompt = [
    "Distill this recent coding session into ONE concise project memory checkpoint.",
    'Return JSON only: {"title": "short title <=80 chars", "summary": "2-4 concise sentences covering key decisions, root causes, files changed, and open next steps"}.',
    "Distinguish requested work from verified outcomes. Tool counts alone do not establish completion. Omit unsupported claims.",
    "Never include secrets, tokens, or credentials.",
    "",
    digest.length > room ? collectBranchDigest(ctx, room) : digest,
  ].join("\n");
  let message: DistillationMessage;
  try {
    const stream = registry.streamSimple(
      model,
      {
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: prompt }],
            timestamp: Date.now(),
          },
        ],
      },
      { ...(signal ? { signal } : {}), reasoning: "off" },
    );
    message = await stream.result();
  } catch {
    return {
      saved: false,
      reason: signal?.aborted ? "cancelled" : "model-error",
    };
  }
  if (signal?.aborted || message?.stopReason === "aborted") {
    return { saved: false, reason: "cancelled" };
  }
  if (message?.stopReason === "error")
    return { saved: false, reason: "model-error" };
  if (message?.stopReason && message.stopReason !== "stop") {
    return { saved: false, reason: "incomplete-distillation" };
  }
  const raw = (message?.content ?? [])
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text!)
    .join("\n")
    .trim();
  const match = /\{[\s\S]*\}/.exec(raw);
  if (!match) return { saved: false, reason: "unparseable-distillation" };
  let parsed: { title?: unknown; summary?: unknown };
  try {
    parsed = JSON.parse(match[0]) as { title?: unknown; summary?: unknown };
  } catch {
    return { saved: false, reason: "invalid-json" };
  }
  const title =
    typeof parsed.title === "string"
      ? shorten(parsed.title.replace(/[\r\n]+/g, " ").trim(), MAX_TITLE)
      : "";
  const summary =
    typeof parsed.summary === "string"
      ? shorten(parsed.summary.trim(), MAX_SUMMARY)
      : "";
  if (!title || !summary) return { saved: false, reason: "empty-fields" };
  const { uid: actUid, at: nowIso } = createActivityIdentity();
  // Emit canonical OKF Activity frontmatter so both queryVaultFts (auto-recall) and
  // recallVault (bookie_search / Daddy Dashboard) index and surface distilled checkpoints.
  const frontmatter = JSON.stringify({
    type: "Activity",
    title,
    status: "stable",
    generated: { by: "process:pi-bookie-auto-distill", at: nowIso },
    bookie: {
      profile: "1.0",
      uid: actUid,
      project: "/projects/workspace/project.md",
      state: "active",
      occurred_at: nowIso,
      created_at: nowIso,
      sensitivity: "internal",
    },
  });
  const body = [
    "---",
    frontmatter,
    "---",
    "",
    `# ${title}`,
    "",
    summary,
    "",
  ].join("\n");
  if (containsDetectedSecret(body)) {
    return { saved: false, reason: "secret-detected-in-output" };
  }
  const canonical = realpathSync(vaultRoot);
  const activitiesDir = join(canonical, "projects", "workspace", "activities");
  await mkdir(activitiesDir, { recursive: true, mode: 0o700 });
  if (signal?.aborted) return { saved: false, reason: "cancelled" };
  const target = join(activitiesDir, `auto-${actUid}-${slugTitle(title)}.md`);
  await writeFile(target, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
  return { saved: true, path: target };
}

/**
 * Automatic cheap-model checkpoint distillation on `session_before_compact` + manual `/bookie-distill`.
 * Uses the configured fast model, or the current model at reasoning=off when no fast tier is configured.
 * Opt out with PI_BOOKIE_AUTO_DISTILL=0.
 */
export function registerAutoDistill(
  pi: ExtensionAPI,
  managed: ReturnType<typeof createManagedMemory>,
  authority: ReturnType<typeof createCaptureAuthority>,
  disclosure: ReturnType<typeof createDisclosureAuthority>,
): void {
  pi.on("session_before_compact", async (event, ctx) => {
    if (process.env.PI_BOOKIE_AUTO_DISTILL === "0") return;
    let ecoConfig: EcosystemConfig | undefined;
    try {
      ecoConfig = readEcosystemConfig(process.env);
    } catch {
      return;
    }
    if (ecoConfig?.bookie?.autoDistill === false) return;
    if (!authority.canManage() || !disclosure.canManage()) return;
    // Nothing is lost without this checkpoint: the conversation stays in Pi's session file.
    const speaks = () => ctx.hasUI && !directorHere(pi);
    try {
      const selected = await managed.get(ctx).catch(() => undefined);
      const root = selected?.vault?.root;
      if (!root || !existsSync(root)) return;
      const res = await distillSessionCheckpoint(ctx, root, event.signal);
      if (!speaks()) return;
      if (res.saved) {
        ctx.ui.notify(
          "Bookie auto-distilled checkpoint before compaction.",
          "info",
        );
      } else {
        ctx.ui.notify(
          `Bookie skipped automatic checkpoint: ${res.reason ?? "unavailable"}.`,
          "warning",
        );
      }
    } catch {
      if (speaks())
        ctx.ui.notify(
          "Bookie could not finish the automatic checkpoint.",
          "warning",
        );
    }
  });
  pi.registerCommand("bookie-distill", {
    description:
      "Distill a concise, secret-scanned project memory checkpoint using PI_ECO_MODEL_FAST",
    async handler(_args, ctx) {
      if (!authority.canManage() || !disclosure.canManage()) {
        ctx.ui.notify(
          "Bookie auto-distill requires an active managed project memory session.",
          "warning",
        );
        return;
      }
      const selected = await managed.get(ctx).catch(() => undefined);
      const root = selected?.vault?.root;
      if (!root || !existsSync(root)) {
        ctx.ui.notify(
          "No managed Bookie vault exists for this folder yet.",
          "warning",
        );
        return;
      }
      const res = await distillSessionCheckpoint(ctx, root);
      if (res.saved) {
        ctx.ui.notify(`Bookie checkpoint distilled: ${res.path}`, "info");
      } else {
        ctx.ui.notify(
          `Bookie checkpoint skipped (${res.reason ?? "unavailable"}).`,
          "warning",
        );
      }
    },
  });
}
