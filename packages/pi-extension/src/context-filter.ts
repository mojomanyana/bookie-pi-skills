import { createHash } from "node:crypto";
import {
  isStaticBookieErrorMessage,
  REMEMBER_SCHEMA_ERROR,
} from "./output-guard.js";
import type {
  ExtensionAPI,
  SessionBeforeCompactEvent,
  SessionBeforeTreeEvent,
} from "@earendil-works/pi-coding-agent";
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Opaque restored handles are hints only; all current authority and active-branch checks still apply. */
function referenceNotice(content: unknown) {
  const references: object[] = [];
  if (
    Array.isArray(content) &&
    content.length === 1 &&
    content[0]?.type === "text" &&
    typeof content[0].text === "string" &&
    Buffer.byteLength(content[0].text) <= 64_000
  ) {
    try {
      const value: unknown = JSON.parse(content[0].text);
      if (value && typeof value === "object") {
        const row = value as Record<string, unknown>;
        const candidates = [
          row,
          ...(Array.isArray(row.references) ? row.references.slice(0, 16) : []),
        ];
        for (const candidate of candidates) {
          if (!candidate || typeof candidate !== "object") continue;
          const item = candidate as Record<string, unknown>;
          if (
            typeof item.bundleId === "string" &&
            /^sha256:[a-f0-9]{64}$/.test(item.bundleId)
          )
            references.push({ kind: "context", bundleId: item.bundleId });
          if (
            typeof item.registrationId === "string" &&
            /^sha256:[a-f0-9]{64}$/.test(item.registrationId) &&
            ["manifest", "final", "partial", "brief"].includes(
              String(item.part),
            )
          )
            references.push({
              kind: "producer",
              registrationId: item.registrationId,
              part: item.part,
            });
        }
      }
    } catch {
      /* Non-JSON history contains no usable handle. */
    }
  }
  return JSON.stringify({
    notice:
      "Bookie reference-only history: bodies and permissions are not restored. Reprepare context or resolve references with current authorization.",
    references: [...new Set(references.map((value) => JSON.stringify(value)))]
      .slice(0, 16)
      .map((value) => JSON.parse(value) as object),
  });
}
function publicFailure(message: {
  toolName: string;
  isError?: boolean;
  content: unknown;
}): string | undefined {
  if (
    message.isError !== true ||
    !Array.isArray(message.content) ||
    message.content.length !== 1 ||
    message.content[0]?.type !== "text"
  )
    return;
  const text: unknown = message.content[0].text;
  if (isStaticBookieErrorMessage(text)) return text;
  // Native schema rejection precedes execute(), so no live receipt exists.
  // Its error includes received arguments and caller-controlled paths: replace
  // the whole message with fixed guidance instead of approving the raw error.
  if (
    message.toolName === "bookie_remember" &&
    typeof text === "string" &&
    text.startsWith('Validation failed for tool "bookie_remember":\n')
  )
    return REMEMBER_SCHEMA_ERROR;
}
type Entry = {
  hash: string;
  assertCurrent: () => Promise<void>;
  inspect?: () => Promise<boolean>;
};
// Only an immediate save's fixed locator fields can use the separate
// reference window. No content, delivery details or evidence selections.
function saveLocator(content: unknown): boolean {
  if (
    !Array.isArray(content) ||
    content.length !== 1 ||
    content[0]?.type !== "text" ||
    Object.keys(content[0]).sort().join() !== "text,type"
  )
    return false;
  const text: unknown = content[0].text;
  if (typeof text !== "string" || Buffer.byteLength(text) > 1024) return false;
  try {
    const v: unknown = JSON.parse(text);
    if (
      !v ||
      typeof v !== "object" ||
      JSON.stringify(v) !== text ||
      Object.keys(v).sort().join() !== "director,readBack,status"
    )
      return false;
    const row = v as {
      status: unknown;
      readBack: Record<string, unknown>;
      director: Record<string, unknown>;
    };
    const { readBack, director } = row;
    if (
      (row.status !== "saved" && row.status !== "already saved") ||
      !readBack ||
      Object.keys(readBack).sort().join() !== "selector,value" ||
      readBack.selector !== "path" ||
      typeof readBack.value !== "string" ||
      !director ||
      Object.keys(director).sort().join() !== "id,state,version"
    )
      return false;
    const key =
      /^\/(?:[a-zA-Z0-9_-]+\/)*activities\/note-([a-f0-9]{32})\.md$/.exec(
        readBack.value,
      )?.[1];
    return (
      !!key &&
      director.id === "w-" + key &&
      typeof director.version === "number" &&
      Number.isSafeInteger(director.version) &&
      director.version > 0 &&
      typeof director.state === "string" &&
      [
        "ready",
        "waiting",
        "decision",
        "replan",
        "paused",
        "working",
        "check",
        "uncertain",
        "verified",
        "cancelled",
        "replaced",
      ].includes(director.state)
    );
  } catch {
    return false;
  }
}
type Preparation = SessionBeforeCompactEvent["preparation"];
type Message = Preparation["messagesToSummarize"][number];
type Result = Extract<Message, { role: "toolResult" }>;

// The receipt validates content only. Do not forward parallel payloads or nested calls.
function view(result: Result, text?: string): Result {
  const { role, toolName, toolCallId, isError, timestamp, usage, durationMs } =
    result;
  return {
    role,
    toolName,
    toolCallId,
    isError,
    timestamp,
    ...(usage ? { usage } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
    content: text === undefined ? result.content : [{ type: "text", text }],
  };
}

// Check the parent message as well as the call id. Providers can reuse ids.
// Summary requests never receive a live grant.
function withoutPrivateCalls(
  m: Message,
  visible?: (id: string, name: string) => boolean,
): Message {
  if (m.role === "toolResult" && m.toolName.startsWith("bookie_"))
    return view(
      m,
      publicFailure(m) ??
        (m.isError
          ? "[Bookie call failed.]"
          : "[Bookie result omitted. Check the source again before use.]"),
    );
  if (
    m.role !== "assistant" ||
    !Array.isArray(m.content) ||
    !m.content.some(
      (b) =>
        b.type === "toolCall" &&
        b.name.startsWith("bookie_") &&
        !visible?.(b.id, b.name),
    )
  )
    return m;
  return {
    ...m,
    content: m.content.map((b) =>
      b.type === "toolCall" &&
      b.name.startsWith("bookie_") &&
      !visible?.(b.id, b.name)
        ? { type: b.type, id: b.id, name: b.name, arguments: {} }
        : b,
    ),
  };
}
export function filterSummary(
  p: Preparation | SessionBeforeTreeEvent["preparation"],
) {
  // Pi keeps the same collection for the tree summarizer. Replace slots in
  // this temporary list, never the entries shared with the session manager.
  if ("entriesToSummarize" in p) {
    if (!p.userWantsSummary) return;
    for (const [i, entry] of p.entriesToSummarize.entries()) {
      if (entry.type !== "message") continue;
      const message = withoutPrivateCalls(entry.message);
      if (message !== entry.message)
        p.entriesToSummarize[i] = { ...entry, message };
    }
    return;
  }
  for (const part of ["messagesToSummarize", "turnPrefixMessages"] as const) {
    const current = p[part];
    let copy: Message[] | undefined;
    for (const [i, original] of current.entries()) {
      const next = withoutPrivateCalls(original);
      if (next !== original) (copy ??= current.slice())[i] = next;
    }
    if (copy) p[part] = copy;
  }
}

/** Filters only Bookie-owned tool calls and results; quotations in other messages are outside this boundary. */
export function createBookieContextFilter(pi: ExtensionAPI) {
  const live = new Map<string, Entry>();
  const locators = new Map<string, Entry>();
  const lookup = (id: string) => live.get(id) ?? locators.get(id);
  // Mark existing receipts at a real user boundary. A custom continuation
  // should retain the same working set as its initiating request.
  const earlier = new WeakSet<object>();
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "user") {
      for (const receipt of live.values()) earlier.add(receipt);
    }
  });
  let epoch = 0;
  const reset = () => {
    epoch++;
    live.clear();
    locators.clear();
  };
  pi.on("session_start", reset);
  pi.on("session_shutdown", reset);
  pi.on("model_select", reset);
  pi.on("session_tree", reset);
  pi.on("context", async (event) => {
    const selectedEpoch = epoch;
    const messages: Message[] = [];
    let parent: Message | undefined;
    const checked: {
      parent: Message | undefined;
      callId: string;
      name: string;
      entry: { hash: string; assertCurrent: () => Promise<void> };
    }[] = [];
    const retire = (
      callId: string,
      entry: { hash: string; assertCurrent: () => Promise<void> },
    ) => {
      // Do not erase a new observation remembered under this ID while awaiting.
      if (live.get(callId) === entry) live.delete(callId);
      if (locators.get(callId) === entry) locators.delete(callId);
    };
    let invalidated = false;
    let expiredSource = false;
    for (const message of event.messages) {
      if (message.role === "assistant") parent = message;
      else if (message.role !== "toolResult") parent = undefined;
      if (
        message.role !== "toolResult" ||
        !message.toolName.startsWith("bookie_")
      ) {
        messages.push(message);
        continue;
      }
      // A fixed failure is historical status, not a returned body or permission.
      // It must remain intelligible after reset/revocation without restoring data.
      const failure = publicFailure(message);
      if (failure) {
        messages.push(view(message, failure));
        continue;
      }
      const entry =
        live.get(message.toolCallId) ??
        (message.toolName === "bookie_remember" && !message.isError
          ? locators.get(message.toolCallId)
          : undefined);
      let valid = false;
      if (
        !invalidated &&
        epoch === selectedEpoch &&
        entry &&
        digest(message.content) === entry.hash
      ) {
        try {
          // A timeline can prove its file changed under the same valid
          // authority. Retire only that observation, then recheck the rest.
          // A permission failure always throws and scrubs the entire group.
          if (entry.inspect && !(await entry.inspect())) {
            retire(message.toolCallId, entry);
            expiredSource = true;
          } else {
            if (!entry.inspect) await entry.assertCurrent();
            valid = true;
            checked.push({
              parent,
              callId: message.toolCallId,
              name: message.toolName,
              entry,
            });
          }
        } catch {
          retire(message.toolCallId, entry);
          invalidated = true;
        }
      }
      messages.push(
        view(message, valid ? undefined : referenceNotice(message.content)),
      );
    }
    // A sole successful validation has no later successful read to recheck against.
    // Multiple results retain the aggregate replay; any failure or epoch change still scrubs all bodies.
    if (
      !invalidated &&
      epoch === selectedEpoch &&
      (expiredSource || checked.length > 1)
    ) {
      for (const { callId, entry } of checked) {
        try {
          await entry.assertCurrent();
        } catch {
          retire(callId, entry);
          invalidated = true;
          break;
        }
      }
    }
    const revoked =
      invalidated ||
      epoch !== selectedEpoch ||
      checked.some(({ callId, entry }) => lookup(callId) !== entry);
    // An assistant's arguments may contain the full note even when the
    // corresponding result is only a locator. Use the same live checks for both.
    for (const [i, message] of messages.entries()) {
      if (message.role === "assistant")
        messages[i] = withoutPrivateCalls(
          message,
          (id, name) =>
            !revoked &&
            checked.some(
              (c) => c.parent === message && c.callId === id && c.name === name,
            ),
        );
      else if (
        revoked &&
        message.role === "toolResult" &&
        message.toolName.startsWith("bookie_") &&
        !publicFailure(message)
      )
        messages[i] = view(message, referenceNotice(message.content));
    }
    return { messages };
  });
  return {
    remember(
      callId: string,
      result: { content: unknown },
      assertCurrent: () => Promise<void>,
      kind: "save" | "body" = "body",
      inspect?: () => Promise<boolean>,
    ) {
      live.delete(callId);
      locators.delete(callId);
      const entry = {
        hash: digest(result.content),
        assertCurrent,
        ...(inspect ? { inspect } : {}),
      };
      if (kind === "save" && saveLocator(result.content)) {
        locators.set(callId, entry);
        if (locators.size > 8) {
          const first = locators.keys().next();
          if (!first.done) locators.delete(first.value);
        }
        return;
      }
      live.set(callId, entry);
      // Changing an old result alters the prompt from that point onward.
      // Retire older receipts together to avoid rewriting it on every call.
      if (live.size > 8) {
        let retired = 0;
        for (const [id, receipt] of live) {
          if (retired === 4 || (retired > 0 && !earlier.has(receipt))) break;
          live.delete(id);
          retired++;
        }
      }
    },
    reset,
  };
}
