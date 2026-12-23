import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Declared to the model from the first request: everyday save and recall. */
export const BOOKIE_TURN1_TOOLS = [
  "bookie_search",
  "bookie_remember",
  "bookie_read",
  "bookie_checkpoint",
] as const;

/**
 * Registered with deferred exposure (callable by other tools, such as Daddy's parent-run
 * proxy, at all times) and declared to the model once the session shows a need for them.
 */
export const BOOKIE_CONTEXTUAL_TOOLS = [
  "bookie_reference_read",
  "bookie_task_history",
  "bookie_propose_memory",
] as const;

/** A successful memory lookup makes these companions available for the next request. */
const RECALL_TOOLS = new Set(["bookie_search", "bookie_read"]);
const RECALL_COMPANIONS = ["bookie_reference_read", "bookie_task_history"];
/** Only this much of one text is inspected for tool names. */
const MAX_SCANNED_CHARS = 256 * 1024;

type Surface = {
  getActiveTools?: () => string[];
  setActiveTools?: (names: string[]) => void;
  getAllTools?: () => Array<{ name: string }>;
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content.slice(0, MAX_SCANNED_CHARS);
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (text.length >= MAX_SCANNED_CHARS) break;
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    )
      text += (block as { text: string }).text + "\n";
  }
  return text.slice(0, MAX_SCANNED_CHARS);
}

/** The contextual tools a message makes relevant: named in its text or the tool that produced it. */
export function contextualToolsFor(message: {
  role?: unknown;
  toolName?: unknown;
  isError?: unknown;
  content?: unknown;
  nestedCalls?: unknown;
}): string[] {
  const wanted = new Set<string>();
  const text = textOf(message.content);
  for (const name of BOOKIE_CONTEXTUAL_TOOLS)
    if (text.includes(name)) wanted.add(name);
  if (message.role === "toolResult" && typeof message.toolName === "string") {
    if (
      (BOOKIE_CONTEXTUAL_TOOLS as readonly string[]).includes(message.toolName)
    )
      wanted.add(message.toolName);
    if (message.isError !== true && RECALL_TOOLS.has(message.toolName))
      for (const name of RECALL_COMPANIONS) wanted.add(name);
    // A saved tool result records calls it made for someone else, such as a
    // specialist's proposal run through Daddy's parent-run proxy.
    const nested = (message.nestedCalls as { calls?: unknown } | undefined)
      ?.calls;
    if (Array.isArray(nested))
      for (const record of nested) {
        const name = (record as { name?: unknown } | null)?.name;
        if ((BOOKIE_CONTEXTUAL_TOOLS as readonly unknown[]).includes(name))
          wanted.add(name as string);
      }
  }
  if (message.role === "assistant" && Array.isArray(message.content))
    for (const block of message.content)
      if (
        block &&
        typeof block === "object" &&
        (block as { type?: unknown }).type === "toolCall" &&
        (BOOKIE_CONTEXTUAL_TOOLS as readonly string[]).includes(
          (block as { name?: unknown }).name as string,
        )
      )
        wanted.add((block as { name: string }).name);
  return [...wanted];
}

/**
 * Turn-1 Bookie tools plus contextual activation of the rarely needed ones.
 *
 * Activation only adds tools to the active set; it never removes one. Workspace trust,
 * disclosure authority and approvals remain enforced when a tool runs.
 * PI_BOOKIE_DEFER_TOOLS=1 activates nothing; PI_BOOKIE_EAGER_TOOLS=1 restores declaring
 * every contextual tool from the first request.
 */
export function registerToolActivation(pi: ExtensionAPI) {
  const surface = pi as unknown as Surface;
  const activate = (names: readonly string[]) => {
    if (process.env.PI_BOOKIE_DEFER_TOOLS === "1" || !names.length) return;
    if (!surface.getActiveTools || !surface.setActiveTools) return;
    try {
      const active = new Set(surface.getActiveTools());
      const registered = surface.getAllTools
        ? new Set(surface.getAllTools().map((t) => t.name))
        : new Set(names);
      let changed = false;
      for (const name of names) {
        if (registered.has(name) && !active.has(name)) {
          active.add(name);
          changed = true;
        }
      }
      if (changed) surface.setActiveTools([...active]);
    } catch {
      // Extension runtime actions may not be initialized in loader-only test harnesses.
    }
  };
  const fromBranch = (ctx: unknown): string[] => {
    const wanted = new Set<string>();
    try {
      const branch = (
        ctx as { sessionManager?: { getBranch?: () => unknown[] } }
      )?.sessionManager?.getBranch?.();
      for (const entry of branch ?? []) {
        const message = (entry as { type?: unknown; message?: unknown })
          ?.message;
        if (
          (entry as { type?: unknown })?.type === "message" &&
          message &&
          typeof message === "object"
        )
          for (const name of contextualToolsFor(message)) wanted.add(name);
      }
    } catch {
      /* A stale or partial session view only delays contextual activation. */
    }
    return [...wanted];
  };
  const baseline = (ctx: unknown) => {
    activate(
      process.env.PI_BOOKIE_EAGER_TOOLS === "1"
        ? [...BOOKIE_TURN1_TOOLS, ...BOOKIE_CONTEXTUAL_TOOLS]
        : [...BOOKIE_TURN1_TOOLS, ...fromBranch(ctx)],
    );
  };
  pi.on("session_start", (_event, ctx) => baseline(ctx));
  pi.on("before_agent_start", (event, ctx) => {
    baseline(ctx);
    activate(
      contextualToolsFor({
        role: "user",
        content: (event as { prompt?: unknown })?.prompt,
      }),
    );
  });
  pi.on("tool_result", (event) => {
    activate(contextualToolsFor({ ...event, role: "toolResult" }));
  });
  return () => activate(["bookie_reference_read"]);
}
