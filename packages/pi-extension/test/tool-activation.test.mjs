// Which Bookie tools are declared on the first request, and what declares the deferred ones later.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import registerBookie from "../dist/index.js";
import {
  BOOKIE_CONTEXTUAL_TOOLS,
  BOOKIE_TURN1_TOOLS,
  contextualToolsFor,
} from "../dist/tool-activation.js";

const TURN1 = ["bookie_remember", "bookie_search"];
const CONTEXTUAL = [
  "bookie_checkpoint",
  "bookie_propose_memory",
  "bookie_read",
  "bookie_reference_read",
  "bookie_task_history",
];

function host(t, env = {}, branch = []) {
  for (const key of ["PI_BOOKIE_DEFER_TOOLS", "PI_BOOKIE_EAGER_TOOLS"]) {
    const previous = process.env[key];
    if (key in env) process.env[key] = env[key];
    else delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const tools = [];
  const handlers = new Map();
  let active = ["read", "bash"];
  registerBookie({
    registerTool: (tool) => tools.push(tool),
    registerCommand: () => {},
    on: (event, handler) =>
      handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    getActiveTools: () => [...active],
    setActiveTools: (names) => {
      active = [...names];
    },
    getAllTools: () => [{ name: "read" }, { name: "bash" }, ...tools],
  });
  const ctx = { sessionManager: { getBranch: () => branch } };
  const emit = async (event, payload = {}) => {
    for (const handler of handlers.get(event) ?? [])
      await handler(payload, ctx);
  };
  const bookie = () =>
    active.filter((name) => name.startsWith("bookie_")).sort();
  return { tools, emit, bookie, active: () => active };
}

test("every Bookie tool registers deferred; the first request declares only save and search", async (t) => {
  assert.deepEqual([...BOOKIE_TURN1_TOOLS].sort(), TURN1);
  assert.deepEqual([...BOOKIE_CONTEXTUAL_TOOLS].sort(), CONTEXTUAL);
  const h = host(t);
  for (const tool of h.tools) assert.equal(tool.exposure, "deferred");
  await h.emit("session_start");
  await h.emit("before_agent_start", { prompt: "Fix the parser test." });
  assert.deepEqual(h.bookie(), TURN1);
  // Activation adds tools; it never removes another extension's.
  assert.ok(h.active().includes("read") && h.active().includes("bash"));
});

test("a successful memory lookup declares the reader", async (t) => {
  const h = host(t);
  await h.emit("session_start");
  await h.emit("tool_result", {
    toolName: "bookie_search",
    isError: true,
    content: [{ type: "text", text: "Bookie output withheld." }],
  });
  assert.deepEqual(h.bookie(), TURN1);
  await h.emit("tool_result", {
    toolName: "bookie_search",
    isError: false,
    content: [{ type: "text", text: "{}" }],
  });
  assert.deepEqual(h.bookie(), [...TURN1, "bookie_read"].sort());
});

test("a prompt, a tool result or a nested call naming a deferred tool declares only that tool", async (t) => {
  const h = host(t);
  await h.emit("session_start");
  await h.emit("before_agent_start", {
    prompt: "Show bookie_task_history for this task.",
  });
  assert.deepEqual(h.bookie(), [...TURN1, "bookie_task_history"].sort());
  // For example a Principal skill read from disk whose allowed tools list the proposal tool.
  await h.emit("tool_result", {
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: "allowed-tools: bookie_propose_memory" }],
  });
  assert.deepEqual(
    h.bookie(),
    [...TURN1, "bookie_propose_memory", "bookie_task_history"].sort(),
  );
  // A specialist's proposal run through Daddy's parent-run proxy is a nested call.
  const nested = host(t);
  await nested.emit("session_start");
  await nested.emit("tool_result", {
    toolName: "bookie_propose_memory",
    parentToolCallId: "delegate-1",
    isError: false,
    content: [{ type: "text", text: '{"status":"proposed"}' }],
  });
  assert.deepEqual(nested.bookie(), [...TURN1, "bookie_propose_memory"].sort());
});

test("a tool that is named behind a very long log is declared as well", async (t) => {
  const log = "The gate stays shut at low tide.\n".repeat(20_000);
  const h = host(t);
  await h.emit("session_start");
  await h.emit("before_agent_start", {
    prompt: log + "Save this with bookie_checkpoint.",
  });
  await h.emit("tool_result", {
    toolName: "read",
    isError: false,
    content: [
      { type: "text", text: log },
      { type: "text", text: "See bookie_task_history." },
    ],
  });
  assert.deepEqual(
    h.bookie(),
    [...TURN1, "bookie_checkpoint", "bookie_task_history"].sort(),
  );
});

test("a resumed branch declares what it already needed from the first request", async (t) => {
  const h = host(t, {}, [
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "delegate",
        isError: false,
        content: [{ type: "text", text: "done" }],
        nestedCalls: {
          complete: true,
          calls: [{ id: "d/1", name: "bookie_propose_memory", status: "ok" }],
        },
      },
    },
    {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", name: "bookie_task_history" }],
      },
    },
  ]);
  await h.emit("session_start");
  assert.deepEqual(
    h.bookie(),
    [...TURN1, "bookie_propose_memory", "bookie_task_history"].sort(),
  );
});

test("PI_BOOKIE_EAGER_TOOLS restores all seven on the first request; PI_BOOKIE_DEFER_TOOLS declares none", async (t) => {
  const eager = host(t, { PI_BOOKIE_EAGER_TOOLS: "1" });
  await eager.emit("session_start");
  assert.deepEqual(eager.bookie(), [...TURN1, ...CONTEXTUAL].sort());
  const deferred = host(t, { PI_BOOKIE_DEFER_TOOLS: "1" });
  await deferred.emit("session_start");
  await deferred.emit("before_agent_start", {
    prompt: "Use bookie_task_history.",
  });
  await deferred.emit("tool_result", {
    toolName: "bookie_search",
    isError: false,
    content: [],
  });
  assert.deepEqual(deferred.bookie(), []);
});

test("loading the bookie-continuity skill declares every contextual tool, its recipe the checkpoint tool", async () => {
  const named = async (file) =>
    contextualToolsFor({
      role: "toolResult",
      toolName: "read",
      isError: false,
      content: [
        {
          type: "text",
          text: await readFile(
            resolve(import.meta.dirname, "../skills/bookie-continuity", file),
            "utf8",
          ),
        },
      ],
    }).sort();
  assert.deepEqual(
    await named("SKILL.md"),
    CONTEXTUAL.filter((name) => name !== "bookie_checkpoint"),
  );
  assert.ok(
    (await named("references/checkpoint-recipe.md")).includes(
      "bookie_checkpoint",
    ),
  );
});
