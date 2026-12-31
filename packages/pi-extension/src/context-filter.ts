import { createHash } from "node:crypto";
import type { SharedChecks } from "./disclosure-authority.js";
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
/**
 * So many results of each kind stay in the conversation as they are: saves, notes that were read, and results that need
 * a look at all notes of their own ("scan"). All of them are checked again before each request. A result that is no
 * longer kept has to be read again.
 */
const MAX_KEPT = { save: 64, body: 64, scan: 8 };
type Kind = keyof typeof MAX_KEPT;
type Check = (shared?: SharedChecks) => Promise<void>;
type Entry = {
  hash: string;
  assertCurrent: Check;
  inspect?: () => Promise<boolean>;
};
// Only an immediate save's fixed locator fields can use the separate
// reference window. No content, delivery details or evidence selections.
// Director's part is only there when it took over a next action.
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
      !["director,readBack,status", "readBack,status"].includes(
        Object.keys(v).sort().join(),
      )
    )
      return false;
    const row = v as {
      status: unknown;
      readBack: Record<string, unknown>;
      director?: Record<string, unknown> | null;
    };
    const { readBack, director } = row;
    if (
      (row.status !== "saved" && row.status !== "already saved") ||
      !readBack ||
      Object.keys(readBack).sort().join() !== "selector,value" ||
      readBack.selector !== "path" ||
      typeof readBack.value !== "string"
    )
      return false;
    const key =
      /^\/(?:[a-zA-Z0-9_-]+\/)*activities\/note-([a-f0-9]{32})\.md$/.exec(
        readBack.value,
      )?.[1];
    if (!key || director === undefined) return !!key;
    return (
      !!director &&
      Object.keys(director).sort().join() === "id,state,version" &&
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
  const live = {
    save: new Map<string, Entry>(),
    body: new Map<string, Entry>(),
    scan: new Map<string, Entry>(),
  };
  const groups = Object.values(live);
  const lookup = (id: string) =>
    live.body.get(id) ?? live.scan.get(id) ?? live.save.get(id);
  // Input that was refused before anything was read or saved: the text is the model's own, from this conversation.
  const rejected = new Set<string>();
  pi.on("tool_execution_end", (event) => {
    if (
      event.toolName.startsWith("bookie_") &&
      publicFailure({
        toolName: event.toolName,
        isError: event.isError,
        content: event.result?.content,
      })
    )
      rejected.add(event.toolCallId);
    else rejected.delete(event.toolCallId);
  });
  // Mark existing receipts at a real user boundary. A custom continuation
  // should retain the same working set as its initiating request.
  const earlier = new WeakSet<object>();
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "user") {
      for (const group of [live.body, live.scan])
        for (const receipt of group.values()) earlier.add(receipt);
    }
  });
  let epoch = 0;
  const reset = () => {
    epoch++;
    for (const group of groups) group.clear();
    rejected.clear();
  };
  pi.on("session_start", reset);
  pi.on("session_shutdown", reset);
  pi.on("model_select", reset);
  pi.on("session_tree", reset);
  // Not "context": after a changed list there, Pi moves every tool that was
  // declared later to the front, and the provider can read nothing that was
  // sent before from its cache (ADR-0025). This hook's list is sent as it is.
  pi.on("context_with_system", async (event) => {
    const selectedEpoch = epoch;
    const messages: Message[] = [];
    let parent: Message | undefined;
    const checked: {
      parent: Message | undefined;
      callId: string;
      name: string;
      entry: Entry;
    }[] = [];
    const retire = (callId: string, entry: Entry) => {
      // Do not erase a new observation remembered under this ID while awaiting.
      for (const group of groups)
        if (group.get(callId) === entry) group.delete(callId);
    };
    let invalidated = false;
    let expiredSource = false;
    let shared: SharedChecks = new Map();
    for (const message of event.messages) {
      if (message.role === "assistant") parent = message;
      else if (message.role !== "toolResult" && message.role !== "system")
        parent = undefined;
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
        live.body.get(message.toolCallId) ??
        live.scan.get(message.toolCallId) ??
        (message.toolName === "bookie_remember" && !message.isError
          ? live.save.get(message.toolCallId)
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
            if (!entry.inspect) await entry.assertCurrent(shared);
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
      shared = new Map();
      for (const { callId, entry } of checked) {
        try {
          await entry.assertCurrent(shared);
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
            (rejected.has(id) ||
              checked.some(
                (c) =>
                  c.parent === message && c.callId === id && c.name === name,
              )),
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
      assertCurrent: Check,
      kind: Kind = "body",
      inspect?: () => Promise<boolean>,
    ) {
      for (const group of groups) group.delete(callId);
      const entry = {
        hash: digest(result.content),
        assertCurrent,
        ...(inspect ? { inspect } : {}),
      };
      const place: Kind =
        kind === "save" && !saveLocator(result.content) ? "body" : kind;
      const group = live[place];
      group.set(callId, entry);
      if (group.size <= MAX_KEPT[place]) return;
      // Changing an old result alters the prompt from that point onward.
      // Retire older receipts together to avoid rewriting it on every call.
      let retired = 0;
      for (const [id, receipt] of group) {
        if (
          retired === MAX_KEPT[place] / 2 ||
          (retired > 0 && place !== "save" && !earlier.has(receipt))
        )
          break;
        group.delete(id);
        retired++;
      }
    },
    reset,
  };
}
